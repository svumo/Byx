# A Chrome profile for each Claude account

Byx Desktop can match one Google Chrome profile to each Claude account and open it on a press, or when you approve a chat's request.

- **Read:** Chrome's `Local State` (profile folder, name and email only) and whether the Claude extension's folder exists. Only when pressed, or when you approve a chat's request.
- **Saved:** account id, profile folder and Chrome name. No email.
- **The app starts Chrome**, asked over its own `/ws` socket. The engine's job object on Windows would close Chrome with Byx. The window gains no new command.
- **The app decides** the program, the two web addresses and the arguments; a request names only a profile folder and a fixed target. No shell.
- **Connected** is claimed only for a new browser or a newer connected-since time, because claude's list does not say which profile a browser is in.
