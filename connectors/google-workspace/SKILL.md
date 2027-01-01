Gmail, Google Calendar and Google Drive through **gwscli**, Google's official command-line tool for Workspace
(generally available since 24 November 2026: <https://developers.google.com/workspace/guides/workspace-cli>,
<https://developers.google.com/workspace/cli/release-notes>). The tool runs on your own computer and keeps its
sign-in there; each bot signs in for itself.

## Commands (mcp__bot__skill_run name "Google Workspace", args [command, …])
- `mail search <Gmail query> [--max N]` · `mail new` (unread inbox threads not handled yet; prints nothing when none — the pre-check for a mail routine. A thread counts as handled only after `mail seen`: WitBox runs it by itself when a routine run that used `mail new` as its pre-check ends well, so a failed run gets the same threads again. When you call `mail new` yourself, call `mail seen <threadId …>` once you handled them) · `mail seen [threadId …]` · `mail read <threadId>` · `mail labels`
- `mail send --to a@b[,c@d] --subject S [--cc …]` with the body as `input` · `mail label <threadId> --add ID[,ID] | --remove ID[,ID]`
- `cal list [--from ISO] [--to ISO] [--max N]` · `cal create --title T --start ISO --end ISO [--with a@b,…] [--where P]` · `cal update <eventId> [--title …] [--start …] [--end …] [--where …]`
- `drive search <query, e.g. title contains 'report'> [--max N]` · `drive read <fileId>` · `drive upload <path on your computer> [--title T]`
When you tell the user about a message, name its sender and subject, never an id.

## The first time (the owner does this once per bot)
Google requires an OAuth client of the owner's own; with "Personal mode" it is a two-minute step and needs no app review.
1. The owner opens Google's guide above, section "Quick setup: Personal mode", creates the client in the Google Cloud
   console (it works only for their own Google Account) and downloads the client secret JSON file.
2. The owner sends you that file in chat (it lands in ~/witbox/user-files/). Run `auth setup <path>`.
3. Run any command: it answers "sign-in needed", WitBox opens Google's consent page in your browser and hands your
   desktop to the owner, who approves there. Google sends the browser back to 127.0.0.1 on your computer, and the tool
   keeps the sign-in. You never see the password and you never type it.
Never ask for the Google password in chat. If Google shows "this browser or app may not be secure", tell the owner to
sign in from your bot settings → Permissions → Google account first, then repeat step 3.

## When it breaks
- "sign-in needed": run the command again; the hand-off starts by itself. Refresh tokens of a client in "Testing" status can expire after seven days — Personal mode avoids that.
- "changed" (exit 4): a new release of gwscli renamed a command or a flag. `selftest` lists exactly which. Check `gwscli <service> <action> --help` on your computer and repair the FLAGS table and the calls in the connector's code (copy it from the skill's code to ./projects/google-workspace/, fix, test, save_skill again under the same name).

## Not verified yet
This connector was written from Google's documentation and tested against a stand-in for gwscli, not against a real
account. Google's page documents the command names and the Drive flags; the Gmail and Calendar flag names used here
(--query, --threadId, --labelIds, --to, --subject, --body, --summary, --startTime, --endTime …) follow the parameter
names of Google's Workspace MCP tools and are checked by `selftest` against the installed tool's own `--help`.
