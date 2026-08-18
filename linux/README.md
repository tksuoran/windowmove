# WindowMove for GNOME Shell (Wayland)

Hold down the capslock key and move the mouse to drag the window under the
cursor. This is the Linux port of the Windows version in `main.cpp` and the
macOS version in `main_macos.mm`.

It is a GNOME Shell extension rather than an executable because on Wayland no
separate process can do the job: key events only reach the focused client, and
no protocol lets a client move another client's window. Both halves have to run
inside the compositor.

Tested on Ubuntu 26.04 LTS, GNOME Shell 50.

## Installing

- Copy the extension into place:

  ```
  mkdir -p ~/.local/share/gnome-shell/extensions
  cp -r linux/windowmove@tksuoran.github.com ~/.local/share/gnome-shell/extensions/
  ```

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
the lock: the key press does toggle it inside the compositor, and the extension
toggles it back when the drag ends.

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
  version bumped there and a re-test.

## Development

`selftest.js` drives the whole gesture with virtual input devices and checks the
results. Run it against a throwaway compositor, never a real session:

```
XDG_DATA_HOME=$PWD/test-home dbus-run-session -- bash -c '
  gsettings set org.gnome.shell enabled-extensions "[\"windowmove@tksuoran.github.com\"]"
  WINDOWMOVE_SELFTEST=1 gnome-shell --headless --virtual-monitor 1280x800 --wayland
'
```

with the extension copied into `$XDG_DATA_HOME/gnome-shell/extensions/`. It logs
`WINDOWMOVE-TEST ... PASS` lines and terminates the shell when done.
