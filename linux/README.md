# WindowMove for GNOME Shell

Hold down the capslock key and move the mouse to drag the window under the
cursor. This is the Linux port of the Windows version in `main.cpp` and the
macOS version in `main_macos.mm`.

It is a GNOME Shell extension rather than an executable because on Wayland no
separate process can do the job: key events only reach the focused client, and
no protocol lets a client move another client's window. Both halves have to run
inside the compositor.

## Versions

There is one self-contained copy of the extension per supported GNOME Shell
release. Both have the same uuid; install the one matching
`gnome-shell --version`.

- `gnome-50/`: GNOME Shell 50. Tested on Ubuntu 26.04 LTS, Wayland.
- `gnome-46/`: GNOME Shell 46. Tested on Ubuntu 24.04 LTS, Wayland and X11.

They differ in how the capslock release is observed. Mutter 50 reports it
through `MetaDisplay::accelerator-deactivated` when the accelerator is grabbed
with `TRIGGER_RELEASE`. Mutter 46 has neither, so the GNOME 46 copy takes a
modal grab with `Main.pushModal()` for the duration of the drag and receives
the release as an ordinary key event. It also looks the cursor tracker up with
`Meta.CursorTracker.get_for_display()`, as `MetaBackend.get_cursor_tracker()`
does not exist yet in 46. The comment at the top of each `extension.js` lists
the details.

A fix that applies to both has to be made in both copies.

## Installing

- Copy the extension into place:

  ```
  mkdir -p ~/.local/share/gnome-shell/extensions
  cp -r linux/gnome-50/windowmove@tksuoran.github.com ~/.local/share/gnome-shell/extensions/
  ```

  On GNOME Shell 46 (Ubuntu 24.04), copy `linux/gnome-46/windowmove@tksuoran.github.com`
  instead.

  The `mkdir` matters: the extension has to end up in
  `~/.local/share/gnome-shell/extensions/windowmove@tksuoran.github.com/`, and if
  the `extensions` directory does not exist yet, `cp -r` copies the files loose
  into it instead of creating that directory. `gnome-extensions enable` then
  reports that the extension does not exist.

- Log out and log back in. GNOME Shell only scans for extensions when it
  starts, and under Wayland the shell cannot be restarted without ending the
  session.

- Enable it:

  ```
  gnome-extensions enable windowmove@tksuoran.github.com
  ```

  From here on it starts with the session; there is no startup folder shortcut
  or login item to add, and no permissions to grant.

- Check that it is running, and see anything it logged:

  ```
  gnome-extensions info windowmove@tksuoran.github.com
  journalctl --user -b -o cat /usr/bin/gnome-shell | grep WindowMove
  ```

To remove it, `gnome-extensions disable windowmove@tksuoran.github.com` and
delete the directory.

## Using it

Hold capslock, move the mouse, release capslock. The window under the cursor
follows the mouse and is raised to the front. A maximized or tiled window drops
out of that state on the first movement, the same as dragging its title bar.

Capslock is swallowed while the extension is enabled, so it no longer toggles
the lock, not even on a plain tap without a drag: the key press does toggle it
inside the compositor, and after every release the extension reads the lock
state and, if the lock is on, sends a capslock keystroke to turn it off,
verifying and retrying a few times. Because the target is "off" rather than
"undo one toggle", a lock left on by anything else, such as a press that went
to a window inhibiting shortcuts, is cleared by the next capslock press.

## Without installing anything

GNOME can already move a window with the mouse without holding a button, with
different ergonomics: the built-in "Move window" keybinding, `Alt`+`F7`, starts
a move on the *focused* window, the mouse then moves it, and a click or `Enter`
drops it (`Escape` cancels). That is the tap-to-start, tap-to-stop gesture the
macOS port uses over remote desktop, not the hold gesture.

It can be put on capslock, which is the closest you get with no code at all:

```
gsettings set org.gnome.desktop.wm.keybindings begin-move "['Caps_Lock']"
```

Restore the default with:

```
gsettings reset org.gnome.desktop.wm.keybindings begin-move
```

Note that this leaves capslock toggling the lock state, and that it acts on the
focused window rather than the window under the cursor.

## Avoiding the capslock toggle entirely

The compositor updates the xkb lock state before keybindings run, so the toggle
cannot be suppressed, only reverted, which briefly flickers the capslock LED.
Remapping the key below the compositor removes the problem instead. With
`keyd`, map capslock to an unused key:

```
[ids]
*

[main]
capslock = f13
```

and change `ACCELERATOR` in `extension.js` to `'F13'`. The `_undoCapsLockToggle`
path then never runs.

The xkb route (`caps:none` in `org.gnome.desktop.input-sources xkb-options`)
does not work for this: it maps the key to `VoidSymbol`, and the accelerator can
no longer resolve it.

## Limitations

- A window which inhibits keyboard shortcuts (virtual machine viewers, remote
  desktop clients use `zwp_keyboard_shortcuts_inhibit`) takes capslock for
  itself, and the gesture does nothing over that window. Mutter only exempts
  bindings whose handler is `NON_MASKABLE`, which an extension cannot set;
  fixing this needs a patched Mutter.

- Fullscreen windows are not moved.

- `metadata.json` pins the GNOME Shell version. A new GNOME release needs the
  version bumped there and a re-test, or a new `gnome-NN/` copy if the API
  changed.

- On GNOME 46 a drag does not start while another modal grab is active, for
  example while a shell menu is open, because the release could not be seen.
  The lock is still turned off, unless capslock is held longer than the two
  seconds of retries; then the next capslock press turns it off.

## Development

`selftest.js` drives the whole gesture with virtual input devices and checks the
results. Run it against a throwaway compositor, never a real session:

```
XDG_DATA_HOME=$PWD/test-home XDG_CONFIG_HOME=$PWD/test-home/config \
  dbus-run-session -- bash -c '
  gsettings set org.gnome.shell enabled-extensions "[\"windowmove@tksuoran.github.com\"]"
  WINDOWMOVE_SELFTEST=1 gnome-shell --headless --virtual-monitor 1280x800 --wayland
'
```

with the extension copied into `$XDG_DATA_HOME/gnome-shell/extensions/`. It logs
`WINDOWMOVE-TEST ... PASS` lines and terminates the shell when done.

`XDG_CONFIG_HOME` is not optional. The settings live in dconf under
`~/.config/dconf/user`, not under `XDG_DATA_HOME`, and `dbus-run-session` only
gives the test its own D-Bus, not its own settings. Without it, the test's
dconf-service writes `enabled-extensions` and `disabled-extensions` straight
into the real session's database. The running session does not notice, but the
values take effect at the next login. If that has happened, write and then
reset the keys from the real session, so that its dconf-service rewrites the
file:

```
dconf write /org/gnome/shell/disabled-extensions "@as []"
dconf reset /org/gnome/shell/disabled-extensions
```

and the same for `enabled-extensions`.

On Ubuntu 24.04 (GNOME 46), two extra things matter:

- Ubuntu's own extensions (desktop icons, dock, tiling) load in the test shell
  too, and the desktop icons window would be picked as the test window.
  Disable them before starting the shell:

  ```
  gsettings set org.gnome.shell disabled-extensions "[\"ding@rastersoft.com\", \"ubuntu-dock@ubuntu.com\", \"ubuntu-appindicators@ubuntu.com\", \"tiling-assistant@ubuntu.com\"]"
  ```

- The test application takes about 30 seconds to map its window in a bare
  `dbus-run-session`, waiting on D-Bus services that never start there. The
  GNOME 46 self test waits for the window instead of using a fixed delay.

The X11 code path can be tested in a nested X server. Start one with
`Xephyr :7 -screen 1280x800 -ac -nolisten tcp &`, run the commands above with
the `gnome-shell` line replaced by
`DISPLAY=:7 WINDOWMOVE_SELFTEST=1 gnome-shell --x11`, and stop Xephyr afterwards.
