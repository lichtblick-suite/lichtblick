"""Load our narrow C ABI; the bridge calls the SDK C++ libraries directly."""
import ctypes as c
from pathlib import Path


STOP = c.CFUNCTYPE(c.c_int, c.c_void_p)
PROGRESS = c.CFUNCTYPE(None, c.c_uint64, c.c_uint64, c.c_uint64, c.c_uint64, c.c_int, c.c_int, c.c_void_p)


class SDK:
    def __init__(self, library):
        self.lib = c.CDLL(str(Path(library).resolve(strict=True)))
        self.lib.hscalib_sdk_abi_version.argtypes = []
        self.lib.hscalib_sdk_abi_version.restype = c.c_uint32
        if self.lib.hscalib_sdk_abi_version() != 3:
            raise RuntimeError("不支持的 hscalib SDK bridge ABI")
        self.lib.hscalib_sdk_solve_a.argtypes = [c.c_char_p]*4 + [c.c_int, c.c_int, c.c_double, c.c_int, c.c_uint64, c.c_char_p, c.c_size_t]
        self.lib.hscalib_sdk_solve_a.restype = c.c_int
        self.lib.hscalib_sdk_inspect.argtypes = [c.c_char_p, c.c_char_p, c.c_char_p, c.c_size_t]
        self.lib.hscalib_sdk_inspect.restype = c.c_int
        self.lib.hscalib_sdk_capture.argtypes = [c.c_char_p,c.c_uint16,c.c_char_p,c.c_size_t,c.c_char_p,c.c_char_p,c.c_char_p,c.c_char_p,c.c_int,c.c_int,c.c_uint32,c.c_int,STOP,STOP,PROGRESS,c.c_void_p,c.c_char_p,c.c_size_t]
        self.lib.hscalib_sdk_capture.restype = c.c_int
        self.lib.hscalib_sdk_mcap_preview.argtypes = [c.c_char_p,c.c_char_p,c.c_char_p,c.c_size_t]
        self.lib.hscalib_sdk_mcap_preview.restype = c.c_int
        self.lib.hscalib_sdk_image_index.argtypes = [c.c_char_p, c.c_char_p, c.c_char_p, c.c_size_t]
        self.lib.hscalib_sdk_image_index.restype = c.c_int
        self.lib.hscalib_sdk_guidance_replay.argtypes = [c.c_char_p, c.c_char_p, c.c_int, c.c_int, c.c_uint64, c.c_uint32, c.c_char_p, c.c_size_t]
        self.lib.hscalib_sdk_guidance_replay.restype = c.c_int

    def call(self, function, *args):
        error = c.create_string_buffer(8192)
        converted = [str(a).encode("utf-8") if isinstance(a, (str, Path)) else a for a in args]
        code = getattr(self.lib, function)(*converted, error, len(error))
        if code:
            raise RuntimeError(error.value.decode("utf-8", errors="replace") or f"SDK bridge error {code}")

    def solve_a(self, input_path, dataset, output, parameters):
        p = parameters
        name, extra = "hscalib_sdk_solve_a", []
        if p.get("platform", "rk3588") == "x5":
            name, extra = "hscalib_sdk_solve_a_product", ["4V Lite"]
            self.entry(name, [c.c_char_p] + self.lib.hscalib_sdk_solve_a.argtypes)
        elif p.get("platform", "rk3588") != "rk3588":
            raise ValueError("不支持的相机平台")
        self.call(name, *extra, input_path, dataset, output, p["clock"], p["columns"], p["rows"],
                  p["square_mm"], p["max_images"], p["max_skew_ns"])

    def entry(self, name, arguments):
        function = getattr(self.lib, name, None)
        if function is None:
            raise RuntimeError("当前 bridge 不支持 4V Lite，请升级匹配 SDK 的 bridge")
        function.argtypes, function.restype = arguments, c.c_int
        return function

    def device_read(self, connection_path, report):
        self.entry("hscalib_sdk_device_read", [c.c_char_p]*3 + [c.c_size_t])
        self.call("hscalib_sdk_device_read", connection_path, report)

    def export_b(self, input_path, output, max_skew_ns=0, max_points=10000000):
        function = getattr(self.lib, "hscalib_sdk_export_b", None)
        if function is None:
            raise RuntimeError("当前 bridge 尚无 B 停位导出入口，请升级 bridge")
        function.argtypes = [c.c_char_p, c.c_char_p, c.c_uint64, c.c_uint64, c.c_char_p, c.c_size_t]
        function.restype = c.c_int
        self.call("hscalib_sdk_export_b", input_path, output, max_skew_ns, max_points)

    def inspect(self, input_path, output):
        self.call("hscalib_sdk_inspect", input_path, output)

    def inspect_index(self, input_path, inspection, index):
        function = getattr(self.lib, "hscalib_sdk_inspect_index", None)
        if function is None:
            self.inspect(input_path, inspection)
            self.image_index(input_path, index)
            return
        function.argtypes = [c.c_char_p]*4 + [c.c_size_t]
        function.restype = c.c_int
        self.call("hscalib_sdk_inspect_index", input_path, inspection, index)

    def export_selected(self, input_path, selection, dataset):
        function = getattr(self.lib, "hscalib_sdk_export_selected", None)
        if function is None:
            raise RuntimeError("当前 bridge 尚无筛选图集入口，请升级 bridge")
        function.argtypes = [c.c_char_p]*4 + [c.c_size_t]
        function.restype = c.c_int
        self.call("hscalib_sdk_export_selected", input_path, selection, dataset)

    def solve_dataset(self, dataset, output, parameters):
        function = getattr(self.lib, "hscalib_sdk_solve_dataset", None)
        if function is None:
            raise RuntimeError("当前 bridge 尚无筛选图集求解入口，请升级 bridge")
        function.argtypes = [c.c_char_p, c.c_char_p, c.c_int, c.c_int, c.c_double, c.c_char_p, c.c_size_t]
        function.restype = c.c_int
        name, extra = "hscalib_sdk_solve_dataset", []
        if parameters.get("platform", "rk3588") == "x5":
            name, extra = "hscalib_sdk_solve_dataset_product", ["4V Lite"]
            self.entry(name, [c.c_char_p] + function.argtypes)
        elif parameters.get("platform", "rk3588") != "rk3588":
            raise ValueError("不支持的相机平台")
        self.call(name, *extra, dataset, output, parameters["columns"], parameters["rows"], parameters["square_mm"])

    def device_sn(self, host, port, report, target=None, expected_active=None, expected_saved=None):
        function = getattr(self.lib, "hscalib_sdk_device_sn", None)
        if function is None:
            raise RuntimeError("当前 SDK bridge 尚无设备 SN 管理入口，请部署更新的 bridge")
        function.argtypes = [c.c_char_p, c.c_uint16, c.c_char_p, c.c_size_t,
                            c.c_char_p, c.c_char_p, c.c_char_p, c.c_char_p, c.c_size_t]
        function.restype = c.c_int
        self.call("hscalib_sdk_device_sn", host, port, target,
                  len(target.encode("utf-8")) if target is not None else 0, expected_active, expected_saved, report)

    def mcap_preview(self, input_path, directory):
        self.call("hscalib_sdk_mcap_preview", input_path, directory)

    def image_index(self, input_path, output):
        self.call("hscalib_sdk_image_index", input_path, output)

    def guidance_replay(self, input_path, directory, board, max_skew_ns, interval_ms):
        self.call("hscalib_sdk_guidance_replay", input_path, directory, board["columns"], board["rows"], max_skew_ns, interval_ms)

    def require_lite_vins(self):
        self.entry("hscalib_sdk_capture_vins_lite", self.lib.hscalib_sdk_capture.argtypes[:-2] + [c.c_char_p] + self.lib.hscalib_sdk_capture.argtypes[-2:])

    def capture(self, host, port, sn, output, report, duration, with_lidar, stopped, progress,
                preview_directory=None, recording_requested=lambda: True, guidance_directory=None, board=None,sampling_config=None,device_config=None, *, lite_vins=False):
        # Keep callbacks alive for the entire blocking native call.
        callback_errors = []
        def update(frames, images, imu, size, ready, phase, _):
            try:
                progress({"frames": frames, "images": images, "imu": imu, "bytes": size, "ready": bool(ready),
                          "phase": {1:"preview", 2:"recording", 3:"draining", 4:"closing_detection",
                                    5:"stopping_source", 6:"verifying_recording"}[phase]})
            except Exception as error:
                callback_errors.append(error)
        stop_callback = STOP(lambda _: int(bool(callback_errors) or stopped()))
        record_callback = STOP(lambda _: int(recording_requested()))
        progress_callback = PROGRESS(update)
        function='hscalib_sdk_capture_samples' if sampling_config is not None else 'hscalib_sdk_capture'
        extra=[]
        if sampling_config is not None:
            native=getattr(self.lib,function,None)
            if native is None:raise RuntimeError('当前 bridge 不支持标定采样，请升级后采集；不会回退为完整大录包')
            native.argtypes=self.lib.hscalib_sdk_capture.argtypes[:-2]+[c.c_char_p]+self.lib.hscalib_sdk_capture.argtypes[-2:]
            native.restype=c.c_int
            extra=[sampling_config]
        if lite_vins:
            if device_config is None or sampling_config is not None or with_lidar:
                raise ValueError('Lite VINS 需要独立的 USB 连续图像和 IMU 采集')
            self.require_lite_vins()
            function = 'hscalib_sdk_capture_vins_lite'
            extra = [device_config]
        elif device_config is not None:
            function='hscalib_sdk_capture_device'
            self.entry(function,self.lib.hscalib_sdk_capture.argtypes[:-2]+[c.c_char_p]*2+self.lib.hscalib_sdk_capture.argtypes[-2:])
            extra=[sampling_config,device_config]
        self.call(function, host, port, sn, len(sn.encode("utf-8")), output, report,
                  preview_directory or Path(output).parent / "preview", guidance_directory,
                  (board or {}).get("columns", 0), (board or {}).get("rows", 0), duration, int(with_lidar),
                  stop_callback, record_callback, progress_callback, None,*extra)
        if callback_errors:
            raise RuntimeError(f"无法保存采集进度：{callback_errors[0]}")
