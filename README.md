# Tree Survey (first test version)

A phone web app for tree condition surveys. Everything is stored on the phone. There is no server and no login.

## Run it on this computer

```powershell
& "R:\Installs\node.exe" "R:\AI\tree-survey\tools\serve.js"
```

Then open http://localhost:5173

## Files

- `index.html`, `app.css`, `app.js`: the app
- `data.js`: the pick lists (species, work tasks, priorities, observations). Edit this to change what the form offers
- `sw.js`: offline support. Change `VERSION` whenever app files change so phones pick up the update
- `vendor/`: Leaflet map library 1.9.4
- `tools/`: local test server and icon generator

## Not built yet

- Syncing to a server, logins, several users
- Groups drawn as shapes (a group is one pin)
- Importing from TreePlotter

## To put on a phone

It must be served over HTTPS for GPS, the camera and offline use to work. Any static host will do.
