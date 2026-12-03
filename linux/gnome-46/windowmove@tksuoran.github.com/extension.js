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
//  - A virtual keyboard device to turn the capslock lock back off. The
//    compositor updates the xkb state before keybindings run, so the lock
//    cannot be suppressed, only reverted. This is the equivalent of the
//    synthesized capslock key events in the Windows version.
//
// Reverting the lock is done against an absolute target rather than by
// toggling it once per drag. After every capslock release the extension reads
// the actual lock state from the keymap, and only if the lock is on does it
// send a capslock keystroke, then checks again and retries a few times. An
// earlier version toggled blindly whenever the mouse had moved, and counted
// its own keystrokes to filter them out. A single missed or miscounted event
// left the lock inverted, and since every later drag toggled it again, no
// amount of pressing capslock would bring it back. Now any capslock press
// returns the lock to off. The cost is that capslock never works as a lock
// key while the extension is enabled, not even on a plain tap.
//
// Differences from the GNOME 50 version:
//  - Mutter 46 has neither MetaDisplay::accelerator-deactivated nor
//    META_KEY_BINDING_TRIGGER_RELEASE, so the accelerator only reports the
//    press. While capslock is held the extension holds a modal grab with
//    Main.pushModal() on an invisible actor, which then receives the capslock
//    release as an ordinary key-release-event. The grab also keeps the release
//    from reaching the focused application. It is taken on every press, even
//    with no window under the cursor, because the lock can only be turned off
//    once the key is up: Mutter ignores a press of a key that is already down.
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

// After capslock is released, wait this long before reading the lock state, so
// that the keymap has caught up (on X11 it is updated by a separate XKB event).
const CHECK_DELAY_MS = 50;
// After sending our own capslock keystroke, wait this long before checking
// that it took effect. Accelerator events in this window are our own.
const VERIFY_DELAY_MS = 250;
// Give up after this many keystrokes that did not turn the lock off. The next
// capslock press tries again.
const MAX_ATTEMPTS = 8;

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
        this._unmanagingId = 0;
        this._grab = null;
        this._grabActor = null;
        this._motionId = 0;
        this._checkId = 0;
        this._attempts = 0;
        // True while our own capslock keystroke may still come back through the
        // accelerator.
        this._correcting = false;
        this._keymap = Clutter.get_default_backend().get_default_seat().get_keymap();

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
                this._onPress();
            });

        if (GLib.getenv('WINDOWMOVE_SELFTEST') === '1') {
            import('./selftest.js')
                .then(module => module.run(this))
                .catch(error => console.error(`WindowMove: self test failed to start: ${error}`));
        }
    }

    disable() {
        this._endDrag();
        this._releaseKeyboard();
        this._cancelCheck();
        this._correcting = false;
        if (this._activatedId)
            global.display.disconnect(this._activatedId);
        if (this._action)
            global.display.ungrab_accelerator(this._action);
        this._activatedId = 0;
        this._action = 0;
        this._virtualKeyboard = null;
    }

    // Capslock was pressed. Hold a modal grab until it is released, whether or
    // not there is a window to drag, so that the release is always seen.
    _onPress() {
        if (this._correcting || this._grab)
            return;
        this._cancelCheck();
        if (!this._grabKeyboard()) {
            // The release cannot be seen. Check anyway, the retries cover a
            // short hold.
            this._attempts = 0;
            this._scheduleCheck(CHECK_DELAY_MS);
            return;
        }
        this._beginDrag();
    }

    // Capslock was released: end the drag, if any, and put the lock back.
    _onRelease() {
        this._endDrag();
        this._releaseKeyboard();
        this._attempts = 0;
        this._scheduleCheck(CHECK_DELAY_MS);
    }

    _scheduleCheck(delay) {
        this._cancelCheck();
        this._checkId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._checkId = 0;
            this._checkCapsLock();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelCheck() {
        if (this._checkId) {
            GLib.source_remove(this._checkId);
            this._checkId = 0;
        }
    }

    // Turn the capslock lock off if it is on, and come back to verify.
    _checkCapsLock() {
        this._correcting = false;
        if (this._grab)
            return; // Capslock is held again; checked when it is released.
        if (!this._keymap.get_caps_lock_state()) {
            this._attempts = 0;
            return;
        }
        if (this._attempts >= MAX_ATTEMPTS) {
            console.warn('WindowMove: could not turn capslock off, trying again at the next press');
            this._attempts = 0;
            return;
        }
        this._attempts++;
        this._correcting = true;
        this._sendCapsLock();
        this._scheduleCheck(VERIFY_DELAY_MS);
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

    // Start a new drag on the window under the cursor, if there is one, and
    // bring it to the front. Raising is optional but I find it useful, same as
    // in the other two ports.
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

        this._window = window;
        // The window can go away in the middle of a drag, for example when its
        // application exits. Mutter aborts the whole shell if a window is moved
        // after that, so the drag has to end before the window is unmanaged.
        this._unmanagingId = window.connect('unmanaging', () => this._endDrag());
        this._anchor(x, y);
        window.raise();

        this._cursorTracker = Meta.CursorTracker.get_for_display(global.display);
        this._motionId = this._cursorTracker.connect('position-invalidated',
            () => this._onMotion());
    }

    // Take a modal grab so that the capslock release, which the accelerator
    // does not report on GNOME 46, arrives at our own actor. The grab can fail,
    // for example when another modal grab is already active; then there is no
    // way to see the release, and no drag is started.
    _grabKeyboard() {
        this._grabActor = new St.Widget({reactive: true, can_focus: true});
        Main.uiGroup.add_child(this._grabActor);
        this._grabActor.connect('key-release-event', (actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Caps_Lock)
                this._onRelease();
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

        this._window.move_frame(true,
            this._startFrame[0] + (x - this._startPointer[0]),
            this._startFrame[1] + (y - this._startPointer[1]));
    }

    _endDrag() {
        if (this._motionId) {
            this._cursorTracker.disconnect(this._motionId);
            this._motionId = 0;
        }
        if (this._unmanagingId) {
            this._window.disconnect(this._unmanagingId);
            this._unmanagingId = 0;
        }
        this._window = null;
    }

    _sendCapsLock() {
        const seat = Clutter.get_default_backend().get_default_seat();
        this._virtualKeyboard ??=
            seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const time = GLib.get_monotonic_time();
        this._virtualKeyboard.notify_keyval(time, Clutter.KEY_Caps_Lock, Clutter.KeyState.PRESSED);
        this._virtualKeyboard.notify_keyval(time, Clutter.KEY_Caps_Lock, Clutter.KeyState.RELEASED);
    }
}
