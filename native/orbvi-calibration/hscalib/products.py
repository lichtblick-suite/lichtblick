"""Station products; IDs mirror the SDK camera contract and are checked at the bridge."""
from pathlib import Path


ROLES = ("front", "right", "rear", "left")
PRODUCTS = {
    "4VL": {"device_model": "orbvi-4vl", "platform": "rk3588", "image_ids": ["3", "2", "4", "5"],
            "transport": "network"},
    "4V Lite": {"device_model": "orbvi-4v-lite", "platform": "x5", "image_ids": ["1", "0", "3", "2"],
                "transport": "uvc_vendor_bulk"},
}


def product(model="4VL"):
    if not isinstance(model, str) or model not in PRODUCTS:
        raise ValueError("仅支持 4VL 和 4V Lite 标定")
    return {"model": model, **PRODUCTS[model], "image_ids": list(PRODUCTS[model]["image_ids"])}


def bindings(model="4VL"):
    return dict(zip(ROLES, product(model)["image_ids"]))


def same_device(job, sn, model):
    return job["sn"] == sn and job["request"].get("model", "4VL") == model


def connection(data):
    p = product(data.get("model", "4VL"))
    if data.get("transport", p["transport"]) != p["transport"]:
        raise ValueError("连接方式与产品型号不一致")
    if p["model"] == "4VL":
        host, port = data.get("host"), data.get("port", 18088)
        if not isinstance(host, str) or not host or len(host) > 253 or any(c.isspace() or c == '\0' for c in host):
            raise ValueError("请填写有效设备地址")
        if isinstance(port, bool) or not isinstance(port, int) or not 0 < port <= 65535:
            raise ValueError("设备端口超出范围")
        return {"model": p["model"], "transport": p["transport"], "host": host, "port": port}
    usb = data.get("usb")
    if not isinstance(usb, dict):
        raise ValueError("请选择 USB 复合设备")
    for key in ("vendor_id", "product_id"):
        if isinstance(usb.get(key), bool) or not isinstance(usb.get(key), int) or not 0 < usb[key] <= 65535:
            raise ValueError("USB VID/PID 必须为非零 16 位整数")
    serial = usb.get("serial_number")
    if not isinstance(serial, str) or not serial or len(serial) > 255 or '\0' in serial:
        raise ValueError("USB 设备缺少有效序列号")
    selector = {key: usb[key] for key in ("vendor_id", "product_id", "serial_number")}
    path = usb.get("sysfs_device_path", "")
    if path:
        if not isinstance(path, str) or '\0' in path or not Path(path).is_absolute() or not Path(path).is_relative_to('/sys/devices'):
            raise ValueError("USB 路径必须是 /sys/devices 下的复合设备父节点")
        selector["sysfs_device_path"] = path
    return {"model": p["model"], "transport": p["transport"], "usb": selector}
