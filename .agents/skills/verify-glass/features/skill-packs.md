# Skill packs

In Settings, the user pastes the GitHub URL of a folder of skills and chooses Preview, which shows the commit, each skill with its description, and a suggested name. Add pack keeps it at that commit under that name. Each pack lists its URL, commit and skills, with Update, which looks for a newer commit, and Remove, which asks first. Once there is a pack, New Thread has a "Skill packs" picker. A Thread started with one names it in its Details, such as "team @ eb74375", and offers its skills as Commands, such as `/team:architect`.

## Sub-features

- `pack-add` previews a folder and adds it as a pack.
- `pack-error` explains a URL Glass can't read skills from.
- `pack-update` checks a pack for a newer commit.
- `pack-thread` gives a pack to a new Thread.
- `pack-remove` removes a pack.

## How to get to it (user POV)

- Choose Settings in the left icon rail, then Skill packs.
- In New Thread, choose the Skill packs chip under the Message box.

## Driving it with glass-verify

Preconditions: `node $V launch --demo` and doctor. The demo's GitHub has `octo-org/skills`, whose `team` folder holds two skills.

1. **Error (`pack-error`).** Choose Settings. `type --role textbox --name "GitHub URL" --text "https://github.com/octo-org/skills/tree/main/nowhere"`, `click --role button --name Preview`, and `wait --text "has no folder nowhere."` under "Couldn't read that Skill pack".
2. **Add (`pack-add`).** Type `https://github.com/octo-org/skills/tree/main/team` instead, `click --role button --name Preview`, and `wait --text "Add pack"`: `form "Skill pack preview"` lists architect and reviewer, with `textbox "Name"` filled in as "team". `hover --role button --name "Add pack"` scrolls to it; screenshot. `click --role button --name "Add pack"` and `wait --text "architect, reviewer"`: `list "Skill packs"` holds it.
3. **Update (`pack-update`).** `click --role button --name "Update team"`, `wait --text "Already up to date at"`, screenshot, and `click --role button --name Close`.
4. **Use it (`pack-thread`).** Choose Threads, `click --role combobox --name "Skill packs"`, `click --role option --name team`, `press --key Escape`. The chip reads "team". Send "Say hello" and `wait --text "Fake reply to: Say hello"`; Details reads "team @ <commit>". `type --role textbox --name Message --text "/team"` and `wait --text "/team:architect"`. Screenshot.
5. **Remove (`pack-remove`).** In Settings, `click --role button --name "Remove team"`, `wait --text "Remove team?"`, `click --role button --name Remove`, and `wait --text "No Skill packs yet."`. New Thread no longer has the Skill packs chip.

## Gotchas

- In Git Bash, put `MSYS_NO_PATHCONV=1` before a command whose text starts with `/`, or it types a Windows path.
- The demo has no way to add a commit to `octo-org/skills`, so an update that changes skills, with its "Update to <commit>" button, isn't covered.
