"""Small C ABI for host-side VINS rectification; no Python OpenCV dependency."""
import ctypes as c
from pathlib import Path


class VinsNative:
    def __init__(self, library, model="4VL"):
        self.model = model
        self.product_abi = model == "4V Lite"
        self.lib = c.CDLL(str(Path(library).resolve(strict=True)))
        for name, args in {
            'profile': [c.c_char_p, c.c_char_p],
            'export': [c.c_char_p, c.c_char_p, c.c_int, c.c_char_p, c.c_char_p],
            'rectify': [c.c_void_p, c.c_int, c.c_char_p, c.c_char_p],
        }.items():
            product_arg = self.product_abi and name in ('profile', 'export')
            fn = getattr(self.lib, 'hscalib_vins_' + name + ('_product' if product_arg else ''))
            if product_arg:
                args = [c.c_char_p] + args
            fn.argtypes = args + [c.c_char_p, c.c_size_t]
            fn.restype = c.c_int
        self.open_native = getattr(self.lib, "hscalib_vins_open_product" if self.product_abi else "hscalib_vins_open")
        self.open_native.argtypes = ([c.c_char_p] if self.product_abi else []) + [c.c_char_p, c.c_int, c.c_char_p, c.c_size_t]
        self.open_native.restype = c.c_void_p
        self.lib.hscalib_vins_close.argtypes = [c.c_void_p]
        self.lib.hscalib_vins_close.restype = None

    def call(self, name, *args):
        error = c.create_string_buffer(8192)
        args = [str(a).encode() if isinstance(a, (str, Path)) else a for a in args]
        if self.product_abi and name in ('profile', 'export'):
            name += '_product'
            args.insert(0, self.model.encode())
        if getattr(self.lib, 'hscalib_vins_' + name)(*args, error, len(error)):
            raise ValueError(error.value.decode(errors='replace') or 'VINS native error')

    def open(self, camera, pair):
        error = c.create_string_buffer(8192)
        model = [self.model.encode()] if self.product_abi else []
        handle = self.open_native(*model, str(camera).encode(), pair, error, len(error))
        if not handle:
            raise ValueError(error.value.decode(errors='replace'))
        return handle
