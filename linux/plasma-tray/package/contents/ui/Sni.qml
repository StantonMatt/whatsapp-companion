pragma ComponentBehavior: Bound
import QtQuick
import org.kde.plasma.workspace.dbus as DBus

Item {
    id: root
    property string source: ""
    readonly property string service: source.split("/")[0]
    readonly property string path: source.includes("/") ? source.slice(source.indexOf("/")) : "/StatusNotifierItem"
    property var properties: ({})
    property var menu: []
    property string menuPath: ""
    property int generation: 0
    property int revealSequence: 0
    property int pendingReveal: 0
    readonly property bool available: source !== ""
    readonly property string title: properties.Title || properties.ToolTip?.[2] || "WhatsApp Companion"
    readonly property string subtitle: properties.ToolTip ? properties.ToolTip[3] || "" : ""
    readonly property string iconName: properties.IconName || ""

    // Unwrap scalars only. Never enumerate D-Bus lists/maps: icon byte lists
    // can contain millions of elements and must stay in Plasma's native model.
    function unwrap(value: var): var {
        for (let depth = 0; depth < 8; ++depth) {
            if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
            if (!value || typeof value !== "object" || typeof value.length === "number" || value.value === undefined) break;
            value = value.value;
        }
        return undefined;
    }

    function itemProperties(item: var): var {
        const tooltip = item.ToolTip;
        return { Id: unwrap(item.Id), Title: unwrap(item.Title), IconName: unwrap(item.IconName),
            Menu: unwrap(item.Menu) || (item.Menu instanceof DBus.objectPath ? item.Menu.toString() : ""),
            ToolTip: ["", [], unwrap(tooltip?.[2]), unwrap(tooltip?.[3])] };
    }

    function menuItems(layout: var): var {
        const children = layout?.[2];
        const items = [];
        // Only direct children are used. Ignore nested layouts and all binary
        // properties (including icon-data), even if the server ignores depth=1.
        for (let i = 0; i < Math.min(children?.length || 0, 128); ++i) {
            const node = children[i];
            const props = node?.[1];
            const id = unwrap(node?.[0]);
            if (typeof id !== "number" || !props) continue;
            items.push({ id: id, properties: { label: unwrap(props.label), enabled: unwrap(props.enabled),
                visible: unwrap(props.visible), "toggle-state": unwrap(props["toggle-state"]) } });
        }
        return items;
    }

    function call(target: string, objectPath: string, iface: string, member: string,
                  signature: string, args: var, done: var, failed: var): void {
        DBus.SessionBus.asyncCall({ service: target, path: objectPath, iface: iface,
            member: member, signature: "(" + signature + ")", arguments: args },
            reply => { if (done) done(reply.values); },
            error => {
                if (failed) failed();
                else console.warn("WhatsApp tray:", member, error.error.message);
            });
    }

    function discover(): void {
        const current = ++generation;
        call("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", "org.freedesktop.DBus.Properties",
             "Get", "ss", ["org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems"], values => {
            if (current !== generation) return;
            const sources = [];
            const registered = values[0];
            for (let i = 0; i < Math.min(registered?.length || 0, 128); ++i) {
                const candidate = unwrap(registered[i]);
                if (typeof candidate === "string") sources.push(candidate);
            }
            if (!sources.includes(source)) { source = ""; properties = ({}); menu = []; menuPath = ""; }
            for (const candidate of sources) {
                const slash = candidate.indexOf("/");
                const bus = slash < 0 ? candidate : candidate.slice(0, slash);
                const objectPath = slash < 0 ? "/StatusNotifierItem" : candidate.slice(slash);
                call(bus, objectPath, "org.freedesktop.DBus.Properties", "Get", "ss",
                     ["org.kde.StatusNotifierItem", "Id"], result => {
                    if (current !== generation) return;
                    // Electron 44 uses an app-specific Id even when Title is empty.
                    // Read other apps' identity only, never their tooltip content.
                    if (!/^WhatsApp Companion_status_icon_[0-9]+$/.test(unwrap(result[0]) || "")) return;
                    call(bus, objectPath, "org.freedesktop.DBus.Properties", "GetAll", "s",
                         ["org.kde.StatusNotifierItem"], values => {
                        if (current !== generation) return;
                        const item = itemProperties(values[0]);
                        source = candidate; properties = item;
                        menuPath = item.Menu || "";
                        refreshMenu();
                    });
                });
            }
        });
    }

    function refreshMenu(): void {
        if (!available || !menuPath) return;
        const current = source;
        call(service, menuPath, "com.canonical.dbusmenu", "GetLayout", "iias",
             [0, 1, ["label", "enabled", "visible", "toggle-state"]], values => {
            if (current !== source) return;
            menu = menuItems(values[1]);
        });
    }

    function event(id: int): void {
        if (!available || !menuPath) return;
        call(service, menuPath, "com.canonical.dbusmenu", "Event", "isvu",
             [id, "clicked", new DBus.int32(0), 0], () => refreshMenu());
    }

    function show(): void {
        // Reuse the app's existing show-only callback. Never call Activate or
        // SecondaryActivate here: both toggle on Electron/Linux.
        const open = menu.find(item => item.properties.label === "Open WhatsApp Companion"
                              && item.properties.enabled !== false && item.properties.visible !== false);
        if (open) event(open.id);
    }

    function reveal(activate: var): void {
        const arm = menu.find(item => item.properties.label === "Prepare drag reveal"
                             && item.properties.enabled !== false);
        if (!arm) { show(); return; }
        const sequence = ++revealSequence;
        const current = source;
        pendingReveal = sequence;
        armDeadline.restart();
        call(service, menuPath, "com.canonical.dbusmenu", "Event", "isvu",
             [arm.id, "clicked", new DBus.int32(0), 0], () => {
            // A late acknowledgement must never launch a toggle after fallback.
            if (pendingReveal !== sequence || source !== current) return;
            pendingReveal = 0;
            armDeadline.stop();
            try { activate(); } catch (error) { show(); }
        }, () => {
            if (pendingReveal !== sequence) return;
            pendingReveal = 0;
            armDeadline.stop();
            show();
        });
    }

    Timer {
        id: armDeadline
        interval: 120
        onTriggered: { root.pendingReveal = 0; root.show(); }
    }

    function activate(x: int, y: int): void {
        if (available) call(service, path, "org.kde.StatusNotifierItem", "Activate", "ii", [x, y], null);
    }

    Component.onCompleted: discover()
    DBus.SignalWatcher {
        service: "org.kde.StatusNotifierWatcher"
        path: "/StatusNotifierWatcher"
        iface: "org.kde.StatusNotifierWatcher"
        function dbusStatusNotifierItemRegistered(): void { root.discover(); }
        function dbusStatusNotifierItemUnregistered(): void { root.discover(); }
    }
    // Backup for missed signals or watcher restarts. No command spawning.
    Timer { interval: 30000; running: true; repeat: true; onTriggered: root.discover() }
    DBus.SignalWatcher {
        service: root.service
        path: root.menuPath
        iface: "com.canonical.dbusmenu"
        enabled: root.available && root.menuPath !== ""
        function dbusLayoutUpdated(): void { root.refreshMenu(); }
        function dbusItemsPropertiesUpdated(): void { root.refreshMenu(); }
    }
}
