// Automated check of the whole gesture, for development only. It is loaded
// just when WINDOWMOVE_SELFTEST=1 is set in the environment of the shell, and
// is meant to be run against a throwaway compositor rather than a real
// session, see linux/README.md:
//
//   gnome-shell --headless --virtual-monitor 1280x800 --wayland
//
// It drives itself with virtual input devices and terminates the shell when
// done, so the whole run is unattended. This is the counterpart of the
// development logging build on macOS: never enabled for daily use.
//
// Unlike the GNOME 50 version, the steps are timed from when the test window
// appears rather than from shell startup. On Ubuntu 24.04 an application in a
// bare dbus-run-session session takes about half a minute to map its first
// window, waiting on D-Bus services that never start there.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

const TEST_APP = 'gnome-calculator';
const WINDOW_TIMEOUT_MS = 60000;

function log_line(message) {
    console.log(`WINDOWMOVE-TEST ${message}`);
}

export function run(extension) {
    const seat = Clutter.get_default_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keymap = seat.get_keymap();

    const now = () => GLib.get_monotonic_time();
    const capslock = state =>
        keyboard.notify_keyval(now(), Clutter.KEY_Caps_Lock, state);
    const testWindow = () =>
        global.display.list_all_windows().find(window => window.allows_move());

    let expected = null;

    const steps = [
        [0, () => {
            const window = testWindow();
            const rect = window.get_frame_rect();
            log_line(`window "${window.get_title()}" at ${rect.x},${rect.y} ${rect.width}x${rect.height}`);
            pointer.notify_absolute_motion(now(),
                rect.x + Math.floor(rect.width / 2),
                rect.y + Math.floor(rect.height / 2));
            expected = [rect.x + 150, rect.y + 100];
        }],
        [600, () => {
            log_line(`caps lock before press: ${keymap.get_caps_lock_state()}`);
            capslock(Clutter.KeyState.PRESSED);
        }],
        [1200, () => {
            log_line(`dragging=${extension._window !== null}`);
            const [x, y] = global.get_pointer();
            pointer.notify_absolute_motion(now(), x + 150, y + 100);
        }],
        [1900, () => {
            const rect = testWindow().get_frame_rect();
            const ok = rect.x === expected[0] && rect.y === expected[1];
            log_line(`moved to ${rect.x},${rect.y}, expected ${expected[0]},${expected[1]}: ${ok ? 'PASS' : 'FAIL'}`);
            capslock(Clutter.KeyState.RELEASED);
        }],
        [2600, () => {
            const restored = keymap.get_caps_lock_state() === false;
            log_line(`dragging=${extension._window !== null}, caps lock restored: ${restored ? 'PASS' : 'FAIL'}`);
        }],
        // A maximized window has to be dropped out of that state first,
        // otherwise Mutter's constraints pin it in place.
        [3200, () => {
            const window = testWindow();
            window.maximize(Meta.MaximizeFlags.BOTH);
            log_line('maximized the test window');
        }],
        [3800, () => {
            const rect = testWindow().get_frame_rect();
            pointer.notify_absolute_motion(now(), rect.x + 200, rect.y + 100);
            capslock(Clutter.KeyState.PRESSED);
        }],
        [4400, () => {
            const [x, y] = global.get_pointer();
            pointer.notify_absolute_motion(now(), x + 120, y + 60);
        }],
        [5000, () => {
            const [x, y] = global.get_pointer();
            pointer.notify_absolute_motion(now(), x + 40, y + 20);
        }],
        [5600, () => {
            const window = testWindow();
            const maximized = window.maximized_horizontally || window.maximized_vertically;
            const rect = window.get_frame_rect();
            log_line(`maximized drag: still maximized=${maximized} frame=${rect.x},${rect.y}: ${maximized ? 'FAIL' : 'PASS'}`);
            capslock(Clutter.KeyState.RELEASED);
        }],
        [6400, () => {
            const off = keymap.get_caps_lock_state() === false;
            log_line(`caps lock off after maximized drag: ${off ? 'PASS' : 'FAIL'}`);
            // A plain tap, no movement, must not leave the lock on either.
            capslock(Clutter.KeyState.PRESSED);
            capslock(Clutter.KeyState.RELEASED);
        }],
        // Get the lock stuck on behind the extension's back, the way a missed
        // event used to, by making it treat a tap as its own keystroke.
        [7000, () => {
            const off = keymap.get_caps_lock_state() === false;
            log_line(`caps lock off after tap: ${off ? 'PASS' : 'FAIL'}`);
            extension._correcting = true;
            capslock(Clutter.KeyState.PRESSED);
            capslock(Clutter.KeyState.RELEASED);
        }],
        [7600, () => {
            log_line(`caps lock stuck on: ${keymap.get_caps_lock_state()}`);
            extension._correcting = false;
            // Any capslock press must bring it back.
            capslock(Clutter.KeyState.PRESSED);
            capslock(Clutter.KeyState.RELEASED);
        }],
        [8400, () => {
            const off = keymap.get_caps_lock_state() === false;
            log_line(`caps lock recovered: ${off ? 'PASS' : 'FAIL'}`);
            // Close the window in the middle of a drag, the way an application
            // that exits or crashes does. Moving a window Mutter has already
            // unmanaged aborts the shell, so the drag has to end with it.
            const rect = testWindow().get_frame_rect();
            pointer.notify_absolute_motion(now(),
                rect.x + Math.floor(rect.width / 2),
                rect.y + Math.floor(rect.height / 2));
            capslock(Clutter.KeyState.PRESSED);
        }],
        [9000, () => {
            log_line(`dragging before close=${extension._window !== null}`);
            testWindow().delete(global.get_current_time());
        }],
        [10000, () => {
            const [x, y] = global.get_pointer();
            pointer.notify_absolute_motion(now(), x + 50, y + 30);
        }],
        [10600, () => {
            const [x, y] = global.get_pointer();
            pointer.notify_absolute_motion(now(), x + 50, y + 30);
        }],
        [11200, () => {
            const ended = extension._window === null;
            log_line(`shell survived window closing mid-drag, drag ended: ${ended ? 'PASS' : 'FAIL'}`);
            capslock(Clutter.KeyState.RELEASED);
        }],
        [11800, () => {
            log_line('DONE');
            global.context.terminate();
        }],
    ];

    const runSteps = () => {
        for (const [delay, callback] of steps) {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                try {
                    callback();
                } catch (error) {
                    log_line(`step failed: ${error}`);
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    };

    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
        log_line(`grabbed accelerator, action=${extension._action}`);
        GLib.spawn_command_line_async(GLib.getenv('WINDOWMOVE_TEST_APP') ?? TEST_APP);
        const started = now();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            if (testWindow() === undefined) {
                if (now() - started < WINDOW_TIMEOUT_MS * 1000)
                    return GLib.SOURCE_CONTINUE;
                log_line('test window did not appear: FAIL');
                global.context.terminate();
                return GLib.SOURCE_REMOVE;
            }
            // Let the window settle into its initial position first.
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                runSteps();
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
        return GLib.SOURCE_REMOVE;
    });
}
