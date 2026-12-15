# SPDX-License-Identifier: MPL-2.0
"""ROS1 bag writer for the offline Kalibr container (export mode only)."""

import argparse
import hashlib
import heapq
import json
from pathlib import Path


IMU = '/timesync/imu/data'
TOPICS = {'/stereo/left', '/stereo/right', IMU}


def records(dataset, side):
    path = dataset / ('timed-images.jsonl' if side else 'imu.jsonl')
    with path.open() as stream:
        for line in stream:
            item = json.loads(line)
            if not side or item['side'] == side:
                yield int(item['timestamp_ns']), item


class BagIndex:
    """ROS may reorder equal-time messages across topics during readback."""

    def __init__(self):
        self.counts = {}
        self.spans = {}
        self.hashes = {topic: hashlib.sha256() for topic in TOPICS}
        self.digest = hashlib.sha256()

    def add(self, topic, ns):
        if topic not in TOPICS or ns <= int(self.spans.get(topic, {}).get('last_ns', 0)):
            raise ValueError('invalid bag topic or non-monotonic timestamp')
        entry = f'{topic}:{ns}\n'.encode()
        self.digest.update(entry)
        self.hashes[topic].update(entry)
        self.counts[topic] = self.counts.get(topic, 0) + 1
        self.spans.setdefault(topic, {'first_ns': str(ns)})['last_ns'] = str(ns)

    def verify(self, actual):
        if set(self.counts) != TOPICS or self.counts != actual.counts:
            raise ValueError('bag incomplete')
        for topic in TOPICS:
            if self.hashes[topic].digest() != actual.hashes[topic].digest():
                raise ValueError(f'bag timestamp mismatch: {topic}')


def export(root, pair):
    import cv2
    import rosbag
    import rospy
    from sensor_msgs.msg import Image, Imu

    out = root / 'output'
    dataset = (out / 'dataset').resolve()
    bag = out / f'{pair}.bag'
    temporary = bag.with_suffix('.bag.partial')
    expected, actual = BagIndex(), BagIndex()
    streams = [records(dataset, side) for side in ('left', 'right', None)]
    with rosbag.Bag(str(temporary), 'w') as writer:
        for ns, item in heapq.merge(*streams, key=lambda row: row[0]):
            if 'side' in item:
                path = (dataset / item['path']).resolve()
                if dataset not in path.parents:
                    raise ValueError('image path escapes dataset')
                image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
                if image is None or image.shape != (256, 320):
                    raise ValueError('invalid rectified image')
                msg = Image()
                msg.header.frame_id = f"pair{pair}_{item['side']}"
                msg.height, msg.width = image.shape
                msg.encoding, msg.step, msg.data = 'mono8', 320, image.tobytes()
                topic = '/stereo/' + item['side']
            else:
                msg = Imu()
                msg.header.frame_id = 'imu'
                msg.orientation_covariance[0] = -1
                for name in ('angular_velocity', 'linear_acceleration'):
                    vector = getattr(msg, name)
                    vector.x, vector.y, vector.z = item[name]
                topic = IMU
            msg.header.stamp = rospy.Time(*divmod(ns, 1_000_000_000))
            writer.write(topic, msg, t=msg.header.stamp)
            expected.add(topic, ns)

    with rosbag.Bag(str(temporary), 'r') as reader:
        for topic, msg, stamp in reader.read_messages():
            ns = msg.header.stamp.to_nsec()
            if ns != stamp.to_nsec():
                raise ValueError('bag timestamp roundtrip mismatch')
            actual.add(topic, ns)
    expected.verify(actual)
    temporary.replace(bag)
    report = dict(complete=True, counts=expected.counts, readback_counts=actual.counts,
                  timestamp_sha256=actual.digest.hexdigest(), streams=expected.spans,
                  camera_time='exposure_midpoint')
    (out / 'bag-report.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', choices=['export'], required=True)
    parser.add_argument('--job-input', type=Path, required=True)
    source = parser.parse_args().job_input
    export(source.parent, json.loads(source.read_text())['parameters']['pair_id'])
