# CanvasTool

A static web app for working with Canvas course exports (`.imscc`) and quiz results:

CanvasTool is mainly a viewer. It allows small text edits but no structural changes: items and modules cannot be added, deleted or moved, and quiz questions, rubrics, files and course settings are read-only.

- **Review & Edit**: browse a course export by module or by type (rubrics are shown read-only with their assignments, group assignments show their group set, and a read-only *Grading* view lists the assignment groups with their weights, drop rules, each item's share of the final grade and the letter-grade scheme), and make small edits to pages, assignments (title, description, points, dates), discussions and announcements, the syllabus, quiz descriptions, web links, and module names and text headers. Items and modules can be published or unpublished; the state is changed everywhere Canvas stores it. Then download a package to import back into Canvas.
- **Compare & Merge**: open two versions of the same course, see every difference down to the word, accept or reject each change (rubrics, quiz questions and course settings are taken or left as whole files), and download the merged result (or open it in the editor). Pages open side by side with the differences highlighted, module and item changes (renames, additions, moves) are listed in plain words under *Course structure*, and after each decision the next undecided change opens.
- **Quiz Analysis**: open Canvas quiz or survey reports and a group roster (both CSV) and read one group's answers at a time, in full, as a compact Q1, Q2, … table, or on a calendar (files at their median submission date, and the days the group submitted; click to see the answers). Several reports (one checkbox per file at the top, labelled and ordered by median submission date) are shown side by side; returning questions are matched by their text, and changes in points or answers are marked. Open (written) answers keep their paragraphs, and can be searched. With several attempts the last one counts by default. Groups can also be created and assigned in the tool. Quiz results stay in memory; the groups are kept in the browser's localStorage (`site/js/quizresults.js`, `site/js/ui/groups.js`). To download the files in Canvas:
  - Quiz results: Quizzes → select the quiz → Quiz Statistics (under Related Items) → Student Analysis.
  - Groups: People → select the group set → the three dots next to **+ Import** and **+ Group** → Download Group Category Roster CSV.

Review & Edit and Compare & Merge have keyboard shortcuts. A hint sits under the navigation, and <kbd>?</kbd> lists them all.

Everything runs in the browser. Course files are never uploaded, and there is no server. Edits are saved in the browser's IndexedDB as you type (`site/js/autosave.js`), together with a copy of the original export, so a closed or crashed tab can be resumed from the start page. The saved copy is removed after a download or when discarded.

## Keeping the package importable

- Only edited files are rewritten. Untouched entries keep their exact bytes, order and timestamps, because the original archive is re-opened and only overridden entries are replaced.
- Edits are spliced into the original text (`site/js/splice.js`). For example, a title edit replaces only the text inside `<title>`, and a page edit replaces only what is inside `<body>`.
- Visual edits keep the original source of every top-level block that was not touched (`site/js/html-chunks.js`).
- Before download, the package is checked (`site/js/validate.js`): well-formed XML, manifest references and identifiers, module references, points and date formats, and internal links. The same checks run on the original export, and only problems the edits *introduce* block the download.

## Development

No build step. Run the local server and open http://localhost:8080:

```sh
npm run dev
```

(Set `PORT` to use another port. Any static server pointed at `site/` works too.)

Tests (Node 22+):

```sh
npm ci
npm test
```

To test against a real export, put an `.imscc` file in `Sample/` (git-ignored). The test suite then also round-trips it.

`site/vendor/jszip.min.js` is a vendored copy of JSZip. Update it with `npm run vendor` after bumping the version.

## Deployment

`.github/workflows/pages.yml` runs the tests and publishes `site/` to GitHub Pages on every push to `main`. In the repository settings, under **Pages**, set **Source** to **GitHub Actions**.
