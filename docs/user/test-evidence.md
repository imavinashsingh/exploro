# Test evidence

The **Evidence** tab shows the proof behind each test result: what the agent reported, and the
screenshot, video and errors Exploro captured. It works on the web and desktop apps.

## Open it

Open it from the right panel's list of surfaces, from **Open evidence** in the thread's **Test run**
section, or with **Open test evidence** in the command palette. It never opens by itself. While
another tab is selected, an open Evidence tab shows how many scenarios failed in the latest run.

The agent's final message in chat is short: totals, problems and what was not tested. Ask it for the
full report, or another format such as one for Jira, when you need it.

## Check a result

Choose a run from the menu at the top. It opens on the latest, and follows a new attempt unless you
chose an older one. Results that failed, were blocked or are inconclusive come first; extra passes
are collapsed. Select a result to see its screenshot, with tabs for the report, errors, steps and log
files. **Watch video** appears when the run's video covers that result.

Each result shows when its verdict was recorded, which can be later than the moment a bug happened.
Use the times in the log files to match single errors against server logs.

## Attempts

When you ask the agent to test something again, such as "run the test again" or "I fixed it, retest
the login", it starts a new attempt with its own results, steps, video and report. Asking it to
finish or add to the current test, such as "also check forgot password", stays in the same attempt.

The agent decides which you meant. If it gets this wrong, say that you want a new attempt, or that it
should continue the current one, before it tests again. A result recorded in the wrong attempt stays
there.

A new attempt shows only what was tested in it. Earlier results are not copied forward.

## Ready-to-share failure bundles

When a run finishes, Exploro writes a bundle for each failed result in the run's `issues` folder: text
for GitHub (`github.md`) and for Jira (`jira.txt`), every recorded browser step, the screenshots and
the error lists, also as a ZIP. On a failed result in the Evidence tab, copy either text or download
the ZIP. `jira.txt` uses Jira Server / Data Center markup. Pasting the GitHub text into Jira Cloud may
not keep its formatting. Attach the files to your issue yourself. Bundles leave out video.

Screenshots hide only password fields, so check a bundle for private data before sharing. Bundles can
be edited like any file, so they are not tamper-proof.

If the agent corrects a result, the old one stays in history and no longer counts. Its bundle becomes a
note naming the correction. Retesting in a new attempt changes nothing in earlier ones.

## Share a bug report

Select a failed scenario and choose **Copy bug report**. You can edit the preview before copying;
your edits don't change the saved results. When the result has a screenshot, **Download ZIP** saves
the edited report and the screenshot together. It does not include logs or video. Attach the files to
your issue yourself. The recorded steps include only the agent's successful browser actions.

## Browser actions

The run's `report.md` and `report.html` list every browser action the agent took, with its time,
including the ones that failed, and a picture of the page after a failure. Text typed into fields
that look like passwords or codes is hidden. Regression suites replay only the actions that worked.

## When you take over the browser

If a thread has a test run and you take control of the agent's browser tab, the run records when you
took and released control, and the console errors and failed requests seen meanwhile, even after the
agent has stopped. Your clicks and typing are not recorded, so the steps have a gap. This works for
agent tabs that run in Exploro's server browser. A server restart can lose a takeover's end.

**Video is not guaranteed during a takeover.** If a recording is already running while the agent
works, it shows whatever is on screen, including anything private you open or type. Recording stops
when the agent's turn ends. Check a video before you share it.

## Errors

Each result keeps the console errors and failed requests seen since the previous result, the newest
50 of each, and says how many it left out. That timing does not show they caused the result. The
reports list them with their times.

## Private data

Exploro removes passwords you typed in chat, values you typed on the secure card, and secrets in web
addresses before it saves results, error lists and reports. It recognizes a chat password written
like "the password is …", so it can miss others. It keeps secure-card values only in memory, so after
a server restart it no longer recognizes earlier ones. It does not cover screenshots, video or runs
saved earlier. Check what you share.
