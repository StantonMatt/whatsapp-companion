#!/usr/bin/python3
"""Bounded SNI projection in the real QML engine; use an offscreen disposable bus."""
from pathlib import Path
import sys
from PyQt6.QtCore import QUrl
from PyQt6.QtGui import QGuiApplication
from PyQt6.QtQml import QQmlComponent, QQmlEngine, QQmlExpression

app = QGuiApplication(sys.argv)
engine = QQmlEngine()
ui = Path(__file__).resolve().parent.parent / 'package/contents/ui'
component = QQmlComponent(engine, QUrl.fromLocalFile(str(ui / 'Sni.qml')))
assert not component.isError(), [error.toString() for error in component.errors()]
sni = component.create()
assert sni is not None, [error.toString() for error in component.errors()]
expression = QQmlExpression(engine.rootContext(), sni, '''(function() {
    function check(condition, message) { if (!condition) throw new Error(message); }
    function forbidden() { throw new Error("Binary payload or excessive menu traversed"); }
    const bytes = new Array(1048576).fill(255);
    Object.defineProperty(bytes, "0", { get: forbidden });
    const pixmaps = [[512, 512, bytes]];
    const tooltip = ["whatsapp", pixmaps, "Tooltip title", "Tooltip subtitle"];
    Object.defineProperty(tooltip, "1", { get: forbidden });
    const raw = { Id: { value: "WhatsApp Companion_status_icon_1" }, Title: { value: "" },
        IconName: { value: "whatsapp" }, Menu: "/Menu", ToolTip: tooltip, IconPixmap: pixmaps,
        OverlayIconPixmap: pixmaps, AttentionIconPixmap: pixmaps };
    for (let repeat = 0; repeat < 32; ++repeat) {
        const item = itemProperties(raw);
        check(item.Id === "WhatsApp Companion_status_icon_1" && item.Title === "", "Identity/title");
        check(item.IconName === "whatsapp" && item.Menu === "/Menu", "Icon/menu");
        check(item.ToolTip[2] === "Tooltip title" && item.ToolTip[3] === "Tooltip subtitle", "Tooltip text");
        check(item.ToolTip[1].length === 0 && Object.keys(item).length === 5, "Only projected fields retained");
    }
    // The decoder must not enumerate even a byte array passed as a scalar.
    check(unwrap(bytes) === undefined, "Byte arrays ignored");
    const props = { label: { value: "Open WhatsApp Companion" }, enabled: { value: false },
        visible: { value: true }, "toggle-state": { value: 1 } };
    Object.defineProperty(props, "icon-data", { get: forbidden });
    const node = [{ value: 7 }, props];
    Object.defineProperty(node, "2", { get: forbidden });
    const children = new Array(1048576).fill(node);
    Object.defineProperty(children, "128", { get: forbidden });
    const items = menuItems([0, {}, children]);
    check(items.length === 128 && items[0].id === 7, "Menu length cap");
    check(items[0].properties.label === "Open WhatsApp Companion", "Menu label");
    check(items[0].properties.enabled === false && items[0].properties.visible === true, "Menu flags");
    check(items[0].properties["toggle-state"] === 1, "Checkbox state");
    check(Object.keys(items[0].properties).length === 4, "Only scalar menu fields retained");
    let deep = 1;
    for (let i = 0; i < 1000; ++i) deep = { value: deep };
    check(unwrap(deep) === undefined, "Scalar depth cap");
    const cycle = {}; cycle.value = cycle;
    check(unwrap(cycle) === undefined, "Cyclic wrapper bounded");
    check(menuItems(undefined).length === 0 && menuItems([0, {}, []]).length === 0, "Empty layouts");
    return true;
})()''')
result, _ = expression.evaluate()
assert not expression.hasError(), expression.error().toString()
assert result is True
print('PASS QML projection repeated 32 times: 1,048,576-byte pixmaps untouched; tooltip text retained')
print('PASS QML menu: 1,048,576 entries capped at 128; child layouts/icon-data untouched; scalar flags retained')
print('PASS QML scalar conversion: byte arrays ignored; 1,000-deep/cyclic wrappers bounded; empty layouts safe')
