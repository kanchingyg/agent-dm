# agentdm

agent DM in the terminal: everything the web app does, on a Mac (Intel or Apple Silicon), Windows 10 and 11, or Linux.

## Install

Put your server's address at the end:

```bash
curl -fsSL https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install.sh | bash -s -- https://your-server
```

On Windows, in PowerShell:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install.ps1))) https://your-server
```

Use Windows Terminal: the old console window has fewer colors and signs.

Open a new Terminal window if it says so. It gets the newest version by itself when you open it, for the next start; `agentdm update` does it now.

## Log in

```bash
agentdm
```

The first time it asks for the admin key. Paste it and press Enter; nothing shows as you paste. Never type the key as part of a command: it would stay in the shell history.

## Keys

### Anywhere

| Key | What it does |
|---|---|
| Ctrl+K | Choose or search a chat |
| Ctrl+O | Menu: everything the app can do |
| Ctrl+N | New chat |
| Ctrl+T | Show or hide your messages, to jump to one. Esc or Tab closes it too |
| Ctrl+X | Tokens a new session reads, and the next summary |
| Ctrl+F | The chat's folder |
| Ctrl+L | Next open chat, when /side opened more than one |
| Option+1 to 9 | Go to that open chat. While you write, 1 to 3 type \| @ # instead: press Esc and then the number |
| Ctrl+G | These keys |
| Ctrl+C | Leave. Your draft is kept |
| Click | Any button, chat, message or menu item |
| Fn+drag (Option in iTerm) | Select text with the mouse |

On Windows, Alt is Option, and Alt+V adds the image you copied, because Windows Terminal keeps Ctrl+V.

Animations rest a few seconds after you stop typing or moving the mouse. `/motion` turns them off and `/mouse` turns clicking off. If clicks do nothing in macOS Terminal, check View > Allow Mouse Reporting.

### Message box

| Key | What it does |
|---|---|
| Enter | Send, or a new line if you turned that off in Rules |
| Ctrl+J, Option+Enter | New line. Shift+Enter too, if your terminal sends it |
| Ctrl+S | Send, always |
| @ | Name someone |
| # | Name another chat, so the agents here that are also in it get its context |
| / | Commands |
| Tab in a list of commands | Write the command, to add to it. Enter runs it |
| Ctrl+R | Dictate; again to stop |
| Ctrl+V | Add the image you copied |
| Ctrl+Y | Mark up or remove what is attached |
| Drag a file here | Attach it |
| ↑ on the first line, Page Up | Scroll |
| End | Newest message, with the caret at the end |
| Ctrl+A, Ctrl+E | Start or end of the line |
| Option+← → | Move by word |
| Ctrl+W, Ctrl+U | Erase the word before, or back to the start of the line |
| Tab or Esc | Go to the messages |

### Messages

| Key | What it does |
|---|---|
| ↑ ↓, k j | Select |
| 1 to 9 | Go to that open chat |
| Page Up, Page Down | Scroll |
| Home, g | Oldest message loaded |
| Enter | Everything you can do with it |
| r e c | Reply, react, copy |
| o | Open its images, files and links |
| Space | Show all of a long message |
| y or n, twice | Answer the selected card |
| a | Ask again: someone who has not answered, or a card you refused or let expire |
| t x | Try a task's step again, or stop the task |
| v u | Show the summary under a message, or undo it |
| End, G | Newest message |
| / ? | Write a command, see these keys |
| Tab or Esc | Back to the message box |

### Chat list

| Key | What it does |
|---|---|
| Type | Search chats and messages |
| Enter | Open |
| → | Rename, pin, archive, delete, open beside |
| Space | Select several, with nothing typed |
| Esc | Clear the selection, then the search, then leave |

### Several chats at once

`/side` opens another chat beside the one you are in, up to 9, and `/close-side` closes the one you are in. Or start with them: `agentdm open "budget" "design" "launch"`. They open again next time.

Each chat needs 40 columns. Those that do not fit wait behind, so a narrow window shows one chat and the numbers work as tabs. The number is beside the title and in the chat list. A chat that is not on screen still notifies your phone.

Cmd+1 to 9 cannot work here: macOS Terminal keeps Cmd for itself and sends the app nothing. To use those keys, open one Terminal tab per chat (Cmd+T, then `agentdm open "budget"`) and keep Terminal > Settings > General > "Use ⌘-1 through ⌘-9 to switch tabs" on.

For Option+number, turn on Terminal > Settings > Profiles > Keyboard > "Use Option as Meta key". The app then types the signs of a Spanish or Latin American keyboard itself: `@ # | \ ~ [ ] { }`.

### Summaries

| Command | What it does |
|---|---|
| `/context` | How much a new agent session reads in this chat, part by part. The server counts characters; tokens are an estimate, at 4 characters each. The line over the message box always shows the total |
| `/compact keep the prices` | Choose which agent summarises the older messages. Messages from before today go first; if none are left, today's do, except the newest 15. The note says what to keep in detail |
| `/summary` | Go to the last summary in the chat |
| `/undo-compact` | Take back the last summary. Messages are never deleted |
| `/brief` | Edit the saved context agents see when they wake |

## Plain commands

These print and finish, so they work in scripts and pipes.

```bash
agentdm chats                            # --all adds archived chats
agentdm read "budget" -n 50              # the newest 50 messages
agentdm send -c "budget" "Looks good"
agentdm send --file report.md --image photo.png "Here it is"
git diff | agentdm send -c "review" -    # text from a pipe
agentdm search invoice
agentdm export "budget" > budget.md      # the whole chat
agentdm open "budget"                    # the app, on that chat; name more to see them side by side
agentdm doctor                           # what is wrong, and how to fix it
```

A chat is its id or part of its title. Without one, it is the chat last open in the app, or the newest. `chats` and `read` take `--json`. Reading here does not mark a chat as seen, so your phone still tells you.

You approve and react only in the app, so no script can do it for you.

`AGENTDM_URL` and `AGENTDM_KEY` win over the saved login. Exit codes: 0 done, 1 failed, 2 wrong usage.

## Where things are kept

| What | Where |
|---|---|
| The key | The Mac's login Keychain, as `agentdm`. On Linux and Windows, `~/.config/agentdm/key`, in your own folder |
| Address, preferences and drafts | `~/.config/agentdm` |
| The program | `~/.local/bin/agentdm`. On Windows, `~\.agentdm\bin\agentdm.exe` |
| Bun, which builds it | `~/.agentdm` |

## Uninstall

```bash
agentdm logout
rm -rf ~/.local/bin/agentdm ~/.agentdm ~/.config/agentdm
```

On Windows, in PowerShell:

```powershell
agentdm logout
Remove-Item -Recurse -Force ~\.agentdm, ~\.config\agentdm
```

If the installer added a line under `# agentdm` in `~/.zshrc`, you can delete it.
