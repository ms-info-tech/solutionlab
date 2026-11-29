# SolutionLab

I built SolutionLab for ITMD 504. It helps a small group pick a tech tool for a task. For example, a book club can ask how to plan meetings. The app suggests a shared calendar and explains what it can and cannot do.

## Try the app on your computer

Use Node.js 24 and pnpm 11. From the folder that holds this file:

1. Run `pnpm install --frozen-lockfile` to install the packages.
2. Run `pnpm start`. The first run needs a MongoDB download unless it is already cached.
3. Open <http://127.0.0.1:3000>. Use a made-up need. To save a plan, create a test account with a password you do not use elsewhere.
4. Save the plan, edit its need, and open it again. Try **Delete plan**, then **Keep plan**. The plan should stay. Stop the server with Ctrl+C.

Run `pnpm test` to check the app. Local tests use a temporary database. Tests for the cloud version use stand-ins for AWS services. Passing them does not mean the app has been deployed.

## How a plan works

```text
Read the need. If it is empty, explain what to enter.
Suggest one tool. Show a reason and a limit.
If the person saves it, check who is signed in.
Store the plan under that account.
To open, change, or delete a plan, check the owner again.
```

The page and its buttons are in `index.html` and `script.js`. The Express server is in `server.js`. The local app uses MongoDB. The separate cloud entry point, `public.js`, uses Cognito for sign-in and DynamoDB for saved plans. It needs its own settings before it can run online. This package does not contain a live site, account details, or deployment instructions.
