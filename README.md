# Dialed In

A to-do list that pays you in puzzle pieces.

Pick something you want to buy and upload its picture. The app turns the picture into a puzzle. Each day you show up and tick it off, one piece is revealed. When the whole picture shows, you've earned it.

## Run it on your own computer

It is plain HTML, CSS and JavaScript. Nothing to install, no account.

1. Download this project (green **Code** button, then **Download ZIP**) and unzip it.
2. Open a terminal in the folder and run:

```bash
python3 -m http.server 4602
```

3. Open `http://localhost:4602` in your browser.

Opening `index.html` directly also works in most browsers.

## Where your data goes

Nowhere. Tasks, puzzles and pictures are saved in your own browser (IndexedDB, with localStorage as a fallback). Nothing is sent to a server, so clearing your browser data clears the app.

## How it works

- **Today:** one-off tasks and daily habits.
- **Puzzles:** choose a picture and a period. A month puzzle has one piece per day of that month.
- **Missing a day:** you pick how many missed days a puzzle tolerates when you create it. The app is on the honour system; you can go back and tick a day you really did.
- **Archive:** finished puzzles.

`tests/index.html` runs the logic tests in the browser.

## Licence

MIT.
