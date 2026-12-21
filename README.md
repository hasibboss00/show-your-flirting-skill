# Show Your Flirting Skill 💘

Anonymous 1-to-1 text chat. No signup, no name, no profile, no chat storage —
chats live in server memory only and disappear when people leave.

## Features
- Boy/girl choice on entry; boys match with girls and girls with boys
- Icebreaker challenge on every match
- Messenger-style GIF/sticker panel (works in every browser) plus keyboard paste/attach
- Tap any message to react, Facebook/Instagram style
- Star rating anytime during chat; your score is kept only on your own phone
- Next / End / Report anytime; reported people are not matched with you again
- 18+ confirmation, phone numbers / emails / links / social IDs are blocked
- Real online count (no fake numbers)

## Run locally
```
node server.js
# open http://localhost:3000
```
No dependencies — plain Node.js (>= 18).

## Deploy (Render)
New Web Service from this repo: runtime Node, build command empty,
start command `node server.js`. Or use the included `render.yaml` blueprint.
Note: matching state is in memory, so run a single instance.
