# 0003: Byx Desktop checks for new versions by itself

Status: accepted (build choice, owner to confirm).

Byx Desktop asks its own release file on GitHub once at start, then at most every 6 hours while it is open, and remembers a newer version. The window only asks the shell what it knows (no network request). A ring on What's new and a banner there offer Download and install, which asks before it stops anything. The check can be turned off in Settings > Updates. This replaces the earlier "only when you ask" rule in desktop/RELEASING.md. A Server's console shows none of it. Not included: silent install, install on quit, system notifications, beta channels, a Check now button.
