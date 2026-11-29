# What I want SolutionLab to do

November 29, 2026 · My local app

I built this project around one question: what tool could help with this need? Someone can try a made-up example without sharing private information. The public page is still an early preview. These stories describe my local app.

## 1. Enter a need

I can type a made-up need and ask for help. A blank need or one over 400 characters gets a message. A good entry gets a tool, a reason, and one limit. If the request fails, my words stay in the box.

```text
CHECK the need before sending it.
IF it is blank or too long, show what to fix.
ELSE ask the server and show its reply.
```

## 2. Pick a tool

I want the page and saved plan to give the same answer. My Express server trims the text, checks it again, and sends the result back as JSON. For “We need to plan our meetings,” the result is a shared calendar. A calendar tracks meeting dates, not who finished each task.

```text
IF the need mentions stock or inventory, suggest a list.
ELSE IF it mentions tasks or projects, suggest a task board.
ELSE IF it mentions schedules, appointments, or meetings, suggest a calendar.
ELSE suggest a short list of needs.
```

## 3. Save and open my plan

My local database keeps the need, suggestion, date, and owner. My list shows only my plans. If the save fails, my page shows an error. A saved plan should still open after a restart.

```text
IF I am signed out, stop.
SAVE the plan under the owner from my session.
OPEN it only when both its ID and owner match.
```

## 4. Edit my plan

I can open the edit box with my saved need already in it. Both the page and the server check the new text. A good edit updates the same record and gives it a new suggestion. A blank edit keeps my old plan. Another account cannot edit it.

```text
IF I cancel, keep the old plan and return to Edit plan.
IF my edit is valid and the plan is mine, update that plan.
AFTER a confirmed save, refresh the list. If unsure, ask me to refresh.
```

## 5. Delete only the plan I choose

My page names the plan and puts focus on Keep plan first. Cancel sends no delete request. The server needs my valid session, the matching plan ID and owner, and my confirmation. Once deleted, the plan stays gone after restart.

```text
IF I choose Keep plan, change nothing.
IF I confirm, delete only the matching plan I own.
REFRESH the list after success. Show an error if the delete is not confirmed.
```

## 6. Keep accounts separate

My local app stores a salted password hash, not a plain password. The browser gets a random session token; the database keeps its hash. Expired sessions cannot open plans. Old records with no owner stay hidden. Sign-out clears the page and puts focus on Username. Sign-in moves focus to the need box unless I already moved elsewhere.

```text
CHECK the session on every saved-plan request.
USE the signed-in account, not an owner ID from the page.
WHEN the account changes, clear old plans and ignore late replies.
```

## 7. Try the whole local demo

I want my edit to stay saved when I leave and come back. I also want to know that another account can’t open my plan. The local checks used two made-up accounts, not real cloud accounts.

```text
SAVE and edit a plan as account A.
CHECK that account B cannot see or change it.
RETURN as A. Reopen the edit, cancel one delete, then confirm it.
RELOAD and check that only the selected plan is gone.
```

## How my local checks work

My [page and database test](../tests/journey.test.js) checks that a saved edit shows up again after I sign back in and reload. My [account tests](../tests/access.test.js) check that one account cannot open another account’s plan. My [demo instructions](../README.md) explain how to run the app on one computer. These are local checks, not proof of a working public site.

## My project links

- Repository: https://github.com/ms-info-tech/solutionlab
- Public preview: https://ms-info-tech.github.io/solutionlab/
- Existing form story: https://hawk-team-byqo1uak.atlassian.net/browse/SCRUM-5
- Server recommendation story: https://hawk-team-byqo1uak.atlassian.net/browse/SCRUM-6
- MongoDB save/reopen story: https://hawk-team-byqo1uak.atlassian.net/browse/SCRUM-7

Jira may ask you to sign in.
