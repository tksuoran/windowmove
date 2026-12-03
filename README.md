# windowmove

Utility for moving windows by moving mouse while holding capslock key. Runs on Windows, macOS and Linux (GNOME on Wayland).

## Windows

The Windows version is `main.cpp`.

### Building using Visual Studio 2022.

- You can download commity edition for free from https://visualstudio.microsoft.com/vs/community/

- Run Visual Studio, choose Open a project or Solution

- Browse to WindowMove.sln, open it

- Build menu / Build Solution

### Building using Clang

- Install Clang. You can download clang for windows from https://github.com/llvm/llvm-project/releases/download/llvmorg-17.0.1/LLVM-17.0.1-win64.exe

- When you try to run executables downloaded for internet, Windows may prompt you that it is not safe. Click on More info, run anyway

- Choose "Add LLVM to the system path for all users"

- Open command prompt, navigate to directory with WindowMove.sln and main.cpp in it

- Run `clang++ main.cpp -DUNICODE -luser32.lib -lgdi32 -WindowMove.exe`

### Building using G++

I have not tested this myself. Good luck.

- Install GCC

- Run `g++ main.cpp -DUNICODE -luser32.lib -lgdi32 -WindowMove.exe`

### Starting WindowMove.exe when you log in to Windows

- Open Windows file explorer

- Type location `%appdata%\Microsoft\Windows\Start Menu\Programs\Startup`

- Right-mouse-drag WindowMove.exe to Startup folder and choose Create shortcut here. Copying or moving the executable there might also work.

### Limitations

- When WindowMove is run as a normal user, it is not able to move windows that are run as Administrator. You can run WindowMove as Administrator to work around this issue.

## macOS

The macOS version is `main_macos.mm`.

### Building

- Install the Xcode command line tools if you do not have them: `xcode-select --install`

- Run `make`. This produces `WindowMove.app`.

- `make dev` produces a development build with logging enabled, see Troubleshooting. Normal builds have logging compiled out entirely.

### Running

- Run `open WindowMove.app`. The app has no window or Dock icon; it just sits in the background.

- On first launch macOS asks for two permissions, both under System Settings > Privacy & Security:

  - **Accessibility** — needed for finding and moving windows

  - **Input Monitoring** — needed for detecting capslock key press and release

- WindowMove notices when the permissions have been granted and activates automatically. If it does not seem to work after granting the permissions, quit it (`killall WindowMove`) and launch it again.

- To quit WindowMove, run `killall WindowMove` or use Activity Monitor.

### Starting WindowMove.app when you log in to macOS

- Open System Settings > General > Login Items, click "+" under "Open at Login" and select WindowMove.app.

### Using through remote desktop software (Parsec, ...)

Remote desktop software does not forward capslock key press and release, only capslock state changes, so the gesture is different when controlling the Mac remotely: tap capslock once to start dragging the window under the cursor, and tap capslock again to stop. The second tap also restores the capslock state on the remote machine.

Tested with Parsec. Other remote desktop software which forwards the capslock state the same way should also work.

### Troubleshooting

- Normal builds do not log anything. To diagnose problems (for example a keyboard or remote desktop software whose capslock does not get detected), build a development build with `make dev` and relaunch. It logs to `~/Library/Logs/WindowMove.log`, including every key event it sees — so everything you type ends up in the log file. Never use a development build for daily work; rebuild with `make` when done. Both rebuilds need the permissions granted again, see below.

- Because the app is ad-hoc signed, macOS treats each rebuild as a different app, and silently ignores previously granted permissions. After running `make` again, reset the stale permissions with `tccutil reset Accessibility com.tksuoran.windowmove` and `tccutil reset ListenEvent com.tksuoran.windowmove`, then relaunch WindowMove and grant the permissions again when it asks.

- The "Quit & Reopen" button in the System Settings permission prompt does not manage to quit WindowMove. Use `killall WindowMove` and `open WindowMove.app` instead; Input Monitoring only takes effect for a freshly started process.

### Limitations

- WindowMove cannot move windows of apps running as root, fullscreen windows, or some system UI.

- Built-in Apple keyboards delay capslock key activation slightly (to avoid accidental presses), so a very quick capslock tap and mouse move may not start a drag.

## Linux

The Linux version is a GNOME Shell extension in `linux/`. There is one copy per supported GNOME Shell release, because the keybinding API it depends on changed in between:

| Directory        | GNOME Shell | Tested on                                  |
| ---------------- | ----------- | ------------------------------------------ |
| `linux/gnome-50` | 50          | Ubuntu 26.04 LTS, Wayland                  |
| `linux/gnome-46` | 46          | Ubuntu 24.04 LTS, Wayland and X11          |

Check your version with `gnome-shell --version` and use the matching directory. Both copies have the same uuid, so install only one of them.

It is an extension rather than an executable because Wayland does not let a separate process do the job: key events only reach the focused application, and no protocol lets a program move another program's window. Both halves have to run inside the compositor.

### Installing

- Copy the extension for your GNOME Shell version into place. The extension has to end up in a directory named after its uuid, so create the target directory first; without it `cp` copies the files loose into `extensions/` and GNOME Shell does not find them. For GNOME Shell 50 (Ubuntu 26.04):

  ```
  mkdir -p ~/.local/share/gnome-shell/extensions
  cp -r linux/gnome-50/windowmove@tksuoran.github.com ~/.local/share/gnome-shell/extensions/
  ```

  For GNOME Shell 46 (Ubuntu 24.04), use `linux/gnome-46/windowmove@tksuoran.github.com` instead.

- Log out and log back in. GNOME Shell only looks for extensions when it starts, and under Wayland the shell cannot be restarted without ending the session.

- Enable it:

  ```
  gnome-extensions enable windowmove@tksuoran.github.com
  ```

- There is nothing to grant and nothing to add to startup: once enabled, the extension is loaded with every session until you disable it.

- To remove it, run `gnome-extensions disable windowmove@tksuoran.github.com` and delete the directory.

### Running

- Hold capslock and move the mouse. The window under the cursor follows the mouse and is raised to the front. A maximized or tiled window drops out of that state on the first movement, the same as dragging its title bar does.

- Capslock no longer toggles the lock while the extension is enabled. The key press does toggle it inside the compositor, and the extension toggles it back when the drag ends.

### Without installing anything

GNOME can already move a window with the mouse without holding a mouse button, with different ergonomics: the built-in "Move window" keybinding, `Alt`+`F7`, starts a move on the *focused* window, the mouse then moves it, and a click or `Enter` drops it (`Escape` cancels). That is the same tap-to-start, tap-to-stop gesture the macOS version uses over remote desktop, rather than the hold gesture.

- To put it on capslock: `gsettings set org.gnome.desktop.wm.keybindings begin-move "['Caps_Lock']"`

- To undo that: `gsettings reset org.gnome.desktop.wm.keybindings begin-move`

This acts on the focused window rather than the window under the cursor, and leaves capslock toggling the lock state.

### Troubleshooting

- If `gnome-extensions enable` reports that the extension does not exist, check that `ls ~/.local/share/gnome-shell/extensions/` lists a `windowmove@tksuoran.github.com` directory rather than the extension's files, and that you have logged out and back in since copying it there.

- Check that the extension is loaded and see anything it logged:

  ```
  gnome-extensions info windowmove@tksuoran.github.com
  journalctl --user -b -o cat /usr/bin/gnome-shell | grep WindowMove
  ```

- A new GNOME release disables the extension, because `metadata.json` lists the GNOME Shell versions it has been tested against. Add the new version there, log out and back in, and enable it again. After upgrading Ubuntu from 24.04 to 26.04, replace the installed `gnome-46` copy with the `gnome-50` one instead.

- See `linux/README.md` for remapping capslock below the compositor, which avoids toggling the lock state at all, and for the self test.

### Limitations

- A window which inhibits keyboard shortcuts (virtual machine viewers and remote desktop clients do this) takes capslock for itself, and the gesture does nothing over that window. Mutter only exempts keybindings which the compositor itself declares non-maskable, which an extension cannot do, so this one needs a patched Mutter.

- WindowMove does not move fullscreen windows.
