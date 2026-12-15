"""Convert machine-readable Kalibr outputs, retaining quality boundaries."""
import math
from zipfile import ZipFile, ZIP_DEFLATED

from .adapters import inverse, multiply, number, transform
from .store import read_json, write_json
from .vins import K, LITE_SOLVE_PROFILE, require
from .vins_quality import evaluate, reprojection_metrics


def matrix(values):
    return [values[i:i+3] for i in range(0,9,3)]


def pose(rotation, center):
    return [rotation[i]+[center[i]] for i in range(3)]+[[0,0,0,1]]


def rotation_error(a, b):
    value = (sum(a[i][j]*b[i][j] for i in range(3) for j in range(3))-1)/2
    return math.degrees(math.acos(max(-1,min(1,value))))


def opencv_matrix(name, t):
    return f'{name}:\n  rows: 4\n  cols: 4\n  dt: d\n  data: '+str([v for row in t for v in row])+'\n'


def convert_front_right(request, out, raw, geometry):
    require(geometry['pair_id'] == 0 and len(raw['pairs']) == 1, '缺少前—右 Kalibr 结果')
    rectified_from_reference = inverse(transform(pose(matrix(geometry['rotation_reference_from_rectified']), [0,0,0])))
    chain = raw['pairs'][0]
    optimization = raw['optimization']
    require(optimization['returncode'] in (0, -11, 139)
            and type(optimization['iterations']) is int and optimization['iterations'] > 0
            and 0 <= number(optimization['final_objective']) < number(optimization['initial_objective']),
            '前—右优化报告无效')
    cameras, rectified = {}, []
    for index, role, side in ((0, 'front', 'left'), (1, 'right', 'right')):
        physical = geometry['cameras'][index]
        camera = chain[f'cam{index}']
        require(physical['role'] == role and camera['rostopic'] == f'/stereo/{side}'
                and camera['resolution'] == [320,256], '前—右相机映射不一致')
        imu_from_rectified = inverse(transform(camera['T_cam_imu']))
        rectified.append(imu_from_rectified)
        reference_from_physical = transform(pose(matrix(physical['rotation_reference_from_camera']), [0,0,0]))
        imu_from_camera = transform(multiply(imu_from_rectified, multiply(rectified_from_reference, reference_from_physical)))
        residual = number(optimization['reprojection_mean_px'][f'cam{index}'])
        require(residual >= 0, '相机重投影误差无效')
        cameras[role] = dict(camera_id=physical['camera_id'], T_imu_from_camera=imu_from_camera,
                             timeshift_cam_imu_s=number(camera['timeshift_cam_imu']),
                             reprojection_mean_px=residual)
    relative_rectified = multiply(inverse(rectified[1]), rectified[0])
    expected = transform(chain['cam1']['T_cn_cnm1'])
    require(all(abs(a-b) < 1e-5 for x,y in zip(relative_rectified,expected) for a,b in zip(x,y)),
            'Kalibr 双目相对外参与 IMU 外参不一致')
    right_from_front = transform(multiply(inverse(cameras['right']['T_imu_from_camera']), cameras['front']['T_imu_from_camera']))
    baseline = math.sqrt(sum(row[3]**2 for row in right_from_front[:3]))
    frozen = number(geometry['baseline_m'])
    require(baseline > 0 and frozen > 0, '前—右基线无效')
    parameters = dict(device_sn=request['sn'], cameras=cameras, T_right_from_front=right_from_front,
                      baseline_m=baseline, frozen_a_baseline_m=frozen, translation_unit='m',
                      time_convention='t_imu = t_camera + timeshift_cam_imu_s')
    write_json(out/'front-right-imu.json', parameters)
    write_json(out/'vins-report.json', dict(schema_version='hscalib-vins-front-right-v1', solver_status='succeeded',
        quality_status='not_evaluated', independent_validation='not_run', a_dependency=request['a_dependency'],
        export_dependencies=request['export_dependencies'], parameters=parameters, sampling=raw['sampling'],
        optimization=optimization, metrics=[
            dict(name='pair0/baseline_error_m', value=abs(baseline-frozen)),
            *[dict(name=f'{role}/reprojection_mean_px', value=value['reprojection_mean_px']) for role,value in cameras.items()],
        ], quality_scope='前—右相机与 IMU 参数已计算，精度待独立验证'))


def convert(request, root):
    out = root/'output'
    raw = read_json(out/'kalibr-results.json')
    profile = read_json(root/'inputs/rectification-profile.json')
    require(all(profile[k] == v for k,v in K.items()), '虚拟相机参数不匹配')
    require(profile['a_dependency'] == request['a_dependency'], 'VINS profile 与 A 来源不一致')
    if request.get('parameters', {}).get('solve_profile') == LITE_SOLVE_PROFILE:
        return convert_front_right(request, out, raw, profile['pairs'][0])
    directory = out/'fisheye_8s'
    directory.mkdir()
    offsets, bodies, physical, metrics = [], [], {}, []
    loop=pose(matrix([1,0,0,0,1,0,0,0,1]),[0,0,0])
    pairs = raw['pairs']
    require(len(pairs)==4, 'Kalibr 输出缺少四组')
    for pair in range(4):
        pair_physical=[]
        chain = pairs[pair]
        geometry = profile['pairs'][pair]
        require(geometry['pair_id']==pair, 'profile pair 顺序不匹配')
        rotation = matrix(geometry['rotation_reference_from_rectified'])
        for side in range(2):
            camera = chain[f'cam{side}']
            require(camera['camera_model']=='pinhole' and camera['distortion_model']=='radtan' and camera['resolution']==[320,256], 'Kalibr 相机模型或尺寸不符')
            require(camera['rostopic']==('/stereo/left' if side==0 else '/stereo/right'), 'Kalibr topic 顺序不符')
            intr = camera['intrinsics']; dist = camera['distortion_coeffs']
            require(len(intr)==len(dist)==4 and all(type(x) in (int,float) and math.isfinite(x) for x in intr+dist), 'Kalibr 内参无效')
            require(intr[0]>0 and intr[1]>0, 'Kalibr 焦距无效')
            td = camera['timeshift_cam_imu']
            require(type(td) in (float,int) and math.isfinite(td), 'Kalibr 时间偏移无效')
            offsets.append(td)
            body = inverse(transform(camera['T_cam_imu']))
            bodies.append(body)
            physical_camera = geometry['cameras'][side]
            rect_from_camera = multiply(inverse(pose(rotation,[0,0,0])), pose(matrix(physical_camera['rotation_reference_from_camera']),[0,0,0]))
            estimate = multiply(body,rect_from_camera)
            pair_physical.append(estimate)
            physical.setdefault(physical_camera['role'],[]).append(estimate)
            name = ('left' if side==0 else 'right')+str(pair)+'.yaml'
            text = '%YAML:1.0\n---\nmodel_type: PINHOLE\ncamera_name: camera\nimage_width: 320\nimage_height: 256\ndistortion_parameters:\n'
            text += ''.join(f'  {key}: {value:.17g}\n' for key,value in zip(('k1','k2','p1','p2'),dist))
            text += 'projection_parameters:\n'+''.join(f'  {key}: {value:.17g}\n' for key,value in zip(('fx','fy','cx','cy'),intr))
            (directory/name).write_text(text)
            metrics.append(dict(name=f'pair{pair}/'+('left' if side==0 else 'right')+'/estimated_intrinsics',
                                value=intr, generation_intrinsics=[158.,158.,160.,128.]))
        baseline = math.sqrt(sum((bodies[2*pair][i][3]-bodies[2*pair+1][i][3])**2 for i in range(3)))
        metrics.append(dict(name=f'pair{pair}/baseline_error_m', value=abs(baseline-geometry['baseline_m'])))
        relative=multiply(inverse(bodies[2*pair]),bodies[2*pair+1])
        metrics.extend([dict(name=f'pair{pair}/relative_rotation_error_deg',value=rotation_error(relative,pose(matrix([1,0,0,0,1,0,0,0,1]),[0,0,0]))),
            dict(name=f'pair{pair}/relative_translation_error_m',value=math.sqrt(sum((relative[i][3]-(geometry['baseline_m'] if i==0 else 0))**2 for i in range(3))))])
        loop=multiply(loop,multiply(inverse(pair_physical[0]),pair_physical[1]))
    for role, estimates in physical.items():
        require(len(estimates)==2, '同物理相机缺少双向估计')
        a,b=estimates
        metrics.extend([dict(name=role+'/imu_rotation_difference_deg', value=rotation_error(a,b)),
                        dict(name=role+'/imu_translation_difference_m', value=math.sqrt(sum((a[i][3]-b[i][3])**2 for i in range(3))))])
    spread = max(offsets)-min(offsets)
    metrics.append(dict(name='timeshift_spread_s', value=spread))
    metrics.extend([dict(name='physical_loop_rotation_error_deg',value=rotation_error(loop,pose(matrix([1,0,0,0,1,0,0,0,1]),[0,0,0]))),
                    dict(name='physical_loop_translation_error_m',value=math.sqrt(sum(loop[i][3]**2 for i in range(3))))])
    # Compatibility export: a single td is selected explicitly and all eight
    # estimates remain in the report. This is an unevaluated experiment.
    imu = raw['imu']
    text = '%YAML:1.0\n---\nimu: 1\nnum_of_cam: 8\nimu_topic: /timesync/imu/data\nimage0_topic: /stereo/left\nimage1_topic: /stereo/right\noutput_path: /home/orbvi/vins_config\n'
    for i in range(8):
        text += f'cam{i}_calib: '+('left' if i%2==0 else 'right')+str(i//2)+'.yaml\n'
    text += 'image_width: 320\nimage_height: 1024\nestimate_extrinsic: 1\n'
    for i,body in enumerate(bodies):
        text += opencv_matrix(f'body_T_cam{i}', body)
    for name, key in (('acc_n','accelerometer_noise_density'),('acc_w','accelerometer_random_walk'),
                      ('gyr_n','gyroscope_noise_density'),('gyr_w','gyroscope_random_walk')):
        value = imu[key]
        require(type(value) in (float,int) and math.isfinite(value) and value>0, 'IMU 噪声输入无效')
        text += f'{name}: {value:.17g}\n'
    text += f'td: {offsets[0]:.17g}\nestimate_td: 1\ng_norm: 9.81007\n'
    text += 'multiple_thread: 1\nuse_gpu: 1\nuse_gpu_acc_flow: 1\nmax_cnt: 150\nmin_dist: 30\nfreq: 10\nF_threshold: 1.0\nshow_track: 0\nshow_on_rivz: 1\nflow_back: 1\nmax_solver_time: 0.04\nmax_num_iterations: 8\nkeyframe_parallax: 10.0\nload_previous_pose_graph: 0\npose_graph_save_path: /home/orbvi/vins_config\nsave_image: 0\n'
    (directory/'fisheye_stereo_imu_config.yaml').write_text(text)
    metrics.extend(reprojection_metrics(out))
    write_json(out/'vins-report.json', dict(schema_version='hscalib-vins-result-v1', solver_status='succeeded',
        trial_quality=evaluate(metrics, out),
        quality_status='not_evaluated', independent_validation='not_run', a_dependency=request['a_dependency'],
        export_dependencies=request['export_dependencies'], metrics=metrics, timeshift_cam_imu_s=offsets,
        generation_camera=K, timing_policy=request.get('parameters',{}).get('timing'),
        imu_noise_source='frozen inputs/imu.yaml; input values, not estimated by this solve',
        td_selection=dict(policy='legacy_pair0_cam0_experimental', value=offsets[0], spread_s=spread),
        camera_time='exposure_midpoint', production_release='not_evaluated',
        quality_scope='已检查输出结构和来源，trial_quality 为试行门限评价。尚未独立验证，不作为可发布标定。'))
    with ZipFile(out/'fisheye_8s-experimental.zip','w',ZIP_DEFLATED) as archive:
        for path in sorted(directory.iterdir()):
            archive.write(path,'fisheye_8s/'+path.name)
        archive.write(out/'vins-report.json','vins-report.json')
