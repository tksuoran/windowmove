// WindowMove for GNOME Shell 46 (Ubuntu 24.04 LTS), on Wayland and X11.
//
// Hold down the capslock key and move the mouse to drag the window under the
// cursor. This is a port of the Windows version in main.cpp and the macOS
// version in main_macos.mm.
//
// This is the GNOME Shell 46 variant of linux/gnome-50/. Mutter 46 can report
// only the press of an accelerator, not its release, so the end of the drag is
// observed through a modal grab instead. See "Differences from the GNOME 50
// version" below.
//
// On Wayland no separate process can implement this: key events only reach the
// focused client, and no protocol lets a client move another client's window.
// Both halves have to run inside the compositor, which is why this port is a
// GNOME Shell extension rather than an executable.
//
// The port uses:
//  - meta_display_grab_accelerator() to observe capslock press and release.
//    Mutter runs keybindings before handing a key event to the focused client
//    (src/core/events.c), so the accelerator fires whatever has focus, and the
//    key never reaches the application. Capslock works as an accelerator even though it is a lock modifier,
//    because Mutter's ignored_modifier_mask contains the lock mask, so the
//    binding matches the same way whether the lock is currently on or off.
//  - MetaCursorTracker::position-invalidated to follow the pointer. Unlike the
//    macOS version there is no polling timer; the compositor already knows
//    when the pointer moves.
//  - meta_window_move_frame() to move the window, the equivalent of
//    SetWindowPos() and the Accessibility API in the other two ports.
//  - A virtual keyboard device to undo the capslock state being toggled when
//    the key was used to drag a window. The compositor updates the xkb state
//    before keybindings run, so the lock cannot be suppressed, only reverted.
//    This is the equivalent of the synthesized capslock key events in the
//    Windows version, and it needs the same "ignore what we just injected"
//    filtering that dwExtraInfo does there.
//
// Differences from the GNOME 50 version:
//  - Mutter 46 has neither MetaDisplay::accelerator-deactivated nor
//    META_KEY_BINDING_TRIGGER_RELEASE, so the accelerator only reports the
//    press. While a drag is in progress the extension holds a modal grab with
//    Main.pushModal() on an invisible actor, which then receives the capslock
//    release as an ordinary key-release-event. The grab also keeps the release
//    from reaching the focused application.
//  - Synthesized capslock keystrokes come back through the accelerator only
//    once, for the press.
//  - MetaBackend has no get_cursor_tracker() yet; the tracker is looked up
//    with meta_cursor_tracker_get_for_display().
//
// See linux/README.md for installing and for how to avoid the capslock toggle
// entirely by remapping the key below the compositor.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const ACCELERATOR = 'Caps_Lock';

// Window types worth dragging. Dragging the desktop, panels or docks is not
// useful, and Mutter would refuse most of it anyway.
const DRAGGABLE_WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

export default class WindowMoveExtension extends Extension {
    enable() {
        this._window = null;
        this._grab = null;
        this._grabActor = null;
        this._motionId = 0;
        this._moved = false;
        // Number of accelerator events still expected from our own synthesized
        // capslock keystrokes, which arrive through the same binding.
        this._syntheticPending = 0;

        this._action = global.display.grab_accelerator(ACCELERATOR,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
        if (this._action === Meta.KeyBindingAction.NONE) {
            console.error(`WindowMove: could not grab ${ACCELERATOR}, another extension may already have it`);
            return;
        }

        // Without this the binding is filtered out unless the shell happens to
        // be in the matching action mode.
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(this._action),
            Shell.ActionMode.ALL);

        this._activatedId = global.display.connect('accelerator-activated',
            (display, action) => {
                if (action !== this._action)
                    return;
                if (this._consumeSynthetic())
                    return;
                this._beginDrag();
            });

        if (GLib.getenv('WINDOWMOVE_SELFTEST') === '1') {
            import('./selftest.js')
                .then(module => module.run(this))
                .catch(error => console.error(`WindowMove: self test failed to start: ${error}`));
        }
    }

    disable() {
        this._endDrag();
        if (this._activatedId)
            global.display.disconnect(this._activatedId);
        if (this._action)
            global.display.ungrab_accelerator(this._action);
        this._activatedId = 0;
        this._action = 0;
        this._virtualKeyboard = null;
    }

    _consumeSynthetic() {
        if (this._syntheticPending === 0)
            return false;
        this._syntheticPending--;
        return true;
    }

    // Top level window under the given position, topmost first. The Windows
    // version walks up from a child window with GetParent(), and the macOS
    // version walks up the Accessibility parent chain; here Mutter already
    // deals only in top level windows, so a hit test against the stack is
    // enough. get_frame_rect() is the rectangle the user sees, without the
    // invisible client side shadow around it.
    _windowAt(x, y) {
        const windows = global.display.sort_windows_by_stacking(
            global.display.list_all_windows());
        for (let i = windows.length - 1; i >= 0; i--) {
            const window = windows[i];
            if (window.minimized || window.is_override_redirect())
                continue;
            if (!DRAGGABLE_WINDOW_TYPES.includes(window.get_window_type()))
                continue;
            const workspace = window.get_workspace();
            if (workspace && !workspace.active)
                continue;
            const rect = window.get_frame_rect();
            if (x >= rect.x && x < rect.x + rect.width &&
                y >= rect.y && y < rect.y + rect.height)
                return window;
        }
        return null;
    }

    // Capslock was pressed: (try to) start a new drag on the window under the
    // cursor, and bring it to the front. Raising is optional but I find it
    // useful, same as in the other two ports.
    _beginDrag() {
        if (this._window)
            return;
        const [x, y] = global.get_pointer();
        const window = this._windowAt(x, y);
        if (window === null)
            return;
        // Fullscreen windows are owned by their application, and Mutter's
        // constraints would refuse the move anyway.
        if (!window.allows_move() || window.is_fullscreen())
            return;

        if (!this._grabKeyboard())
            return;

        this._window = window;
        this._moved = false;
        this._anchor(x, y);
        window.raise();

        this._cursorTracker = Meta.CursorTracker.get_for_display(global.display);
        this._motionId = this._cursorTracker.connect('position-invalidated',
            () => this._onMotion());
    }

    // Take a modal grab so that the capslock release, which the accelerator
    // does not report on GNOME 46, arrives at our own actor. The grab can fail,
    // for example when another modal grab is already active; then there is no
    // way to see the release, and the drag is not started.
    _grabKeyboard() {
        this._grabActor = new St.Widget({reactive: true, can_focus: true});
        Main.uiGroup.add_child(this._grabActor);
        this._grabActor.connect('key-release-event', (actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Caps_Lock)
                this._endDrag();
            return Clutter.EVENT_STOP;
        });
        this._grab = Main.pushModal(this._grabActor);
        if ((this._grab.get_seat_state() & Clutter.GrabState.KEYBOARD) === 0) {
            this._releaseKeyboard();
            return false;
        }
        return true;
    }

    _releaseKeyboard() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        if (this._grabActor) {
            this._grabActor.destroy();
            this._grabActor = null;
        }
    }

    // Remember where the window and the cursor were, so that the window can be
    // positioned relative to the start of the drag instead of by accumulating
    // deltas, which would let it drift under the cursor.
    _anchor(x, y) {
        const rect = this._window.get_frame_rect();
        this._startPointer = [x, y];
        this._startFrame = [rect.x, rect.y];
    }

    _onMotion() {
        if (this._window === null)
            return;
        const [x, y] = global.get_pointer();

        // A maximized or tiled window will not move: Mutter's constraints keep
        // it where it is. Drop it out of that state on the first movement, the
        // way dragging its title bar does, and re-anchor to where it landed.
        if (this._window.maximized_horizontally || this._window.maximized_vertically) {
            this._window.unmaximize(Meta.MaximizeFlags.BOTH);
            this._anchor(x, y);
            return;
        }

        this._moved = true;
        this._window.move_frame(true,
            this._startFrame[0] + (x - this._startPointer[0]),
            this._startFrame[1] + (y - this._startPointer[1]));
    }

    // Capslock was released: end the drag.
    _endDrag() {
        if (this._motionId) {
            this._cursorTracker.disconnect(this._motionId);
            this._motionId = 0;
        }
        this._releaseKeyboard();
        this._window = null;
        if (this._moved) {
            // Capslock was pressed and released, and the mouse was moved, so
            // the window drag function was used. In this case we want to undo
            // capslock state being toggled.
            this._moved = false;
            this._undoCapsLockToggle();
        }
    }

    _undoCapsLockToggle() {
        const seat = Clutter.get_default_backend().get_default_seat();
        this._virtualKeyboard ??=
            seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        // The press comes back through our own accelerator; skip it. The
        // release is not reported on GNOME 46.
        this._syntheticPending = 1;
        const time = GLib.get_monotonic_time();
        this._virtualKeyboard.notify_keyval(time, Clutter.KEY_Caps_Lock, Clutter.KeyState.PRESSED);
        this._virtualKeyboard.notify_keyval(time, Clutter.KEY_Caps_Lock, Clutter.KeyState.RELEASED);
    }
}
