# App notes

Exploro keeps what test runs learn about your app, such as where features are, how workflows go and
quirks to expect, in `qa-runs/app-notes.md` in the project. Later runs in the same project get these
notes when the agent opens the browser. This works for threads in a project.

## What gets saved

When the agent finishes a run, it lists what it learned: new, changed, removed or confirmed notes,
or nothing. Notes save without asking you. If the agent's turn ends without finishing the run,
nothing is saved. The run's report lists every change with the old and new text, and says when
something other than Exploro changed the file.

Notes say how to use your app: where features are, workflow steps and unusual controls. Test
findings belong in results, because a finding may be wrong or get fixed, and a later run that believes
it may not check again. Exploro refuses agent notes worded like findings, such as what was accepted or
rejected or which message appeared. It also refuses notes that look like passwords or sign-in steps.
These checks go by wording, mostly English, so they can miss things or refuse a useful note. They do
not check whether a note is true. What you tell the agent to remember is not checked for findings, and
neither are your own edits to the file.

The file holds up to 12,000 characters; when it is full, the agent has to merge or remove notes first.

## Edit or reset

Edit the file as you like: your own lines stay. Delete it to start over.

Notes are not proof. They can be wrong or outdated, and the agent is told to trust the live page.
The agent can also edit files in your project, so the notes are not protected. In a very long thread,
the agent gets the notes again the next time it opens the browser.
