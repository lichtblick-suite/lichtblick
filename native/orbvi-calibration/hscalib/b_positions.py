"""Single-camera B positions: each of four cameras needs three independent angles."""

def target(data):
    camera, angle = data.get("camera_index"), data.get("angle_index")
    if type(camera) is not int or camera not in range(4) or type(angle) is not int or angle not in (1, 2, 3):
        raise ValueError("B 请指定相机 0–3 和不同板角度编号 1–3")
    return {"camera_index": camera, "angle_index": angle}


def coverage(positions):
    cells = set()
    for item in positions:
        cell = target(item["b_target"])
        if item.get("camera_indices") != [cell["camera_index"]]:
            raise ValueError("B 停位必须仅包含指定相机的合格观测")
        key = (cell["camera_index"], cell["angle_index"])
        if key in cells:
            raise ValueError("B 同一相机的同一角度编号不能重复计数")
        cells.add(key)
    expected = {(camera, angle) for camera in range(4) for angle in (1, 2, 3)}
    if cells != expected:
        raise ValueError("B 需要四路相机各 3 个不同角度，共 12 个有效相机停位")
    return cells
