# SolutionLab

I built SolutionLab for ITMD 504. It helps a small group pick a tech tool for a task. For example, a book club can ask how to plan meetings. The app suggests a shared calendar and explains what it can and cannot do.

## Links for my instructor

- [Cloud app](https://d3ayphrmc60xk0.cloudfront.net/). A visitor can try a made-up need without signing in. Saving, opening, editing, and deleting plans require an account. Use only made-up examples.
- [Source repository](https://github.com/ms-info-tech/solutionlab). Use the cloud-app link above to try the app. GitHub Pages may still show an older static preview until its separate site rebuilds.

The cloud app uses an Express API, Cognito sign-in, and DynamoDB for saved plans. The page calls the API to create, list, open, edit, and delete plans. The `server.js`, `public.js`, `public-auth.js`, and `dynamo-assessment-store.js` files show that work. The six JavaScript application files in this repository match the preserved November 30 release package. The current `index.html` differs from the release only by a GitHub Pages redirect for a future site rebuild and updated source-link wording. On December 18, 2026, AWS reported that the public CloudFront link was deployed and routed to the active Web Function revision `rev-tfomu` from that package. This is a source and deployment check, not a new sign-in or database test.

The separate [deployment wrapper and production dependency files](deployment/README.md) show how that release started the app. Those files contain no private key or account credentials. The release was deployed directly; I did not build a continuous-deployment pipeline.

## Try the app on your computer

Use Node.js 24 and pnpm 11. From the folder that holds this file:

1. Run `pnpm install --frozen-lockfile` to install the packages.
2. Run `pnpm start`. The first run needs a MongoDB download unless it is already cached.
3. Open <http://127.0.0.1:3000>. Use a made-up need. To save a plan, create a test account with a password you do not use elsewhere.
4. Save the plan, edit its need, and open it again. Try **Delete plan**, then **Keep plan**. The plan should stay. Stop the server with Ctrl+C.

Run `pnpm test` to check the source. Local tests use a temporary database. Tests for the cloud version use stand-ins for AWS services. Passing local tests does not, by itself, prove current cloud behavior. All 35 tests passed on December 18, 2026.

## How a plan works

```text
Read the need. If it is empty, explain what to enter.
Suggest one tool. Show a reason and a limit.
If the person saves it, check who is signed in.
Store the plan under that account.
To open, change, or delete a plan, check the owner again.
```

The page and its buttons are in `index.html` and `script.js`. The Express server is in `server.js`. The local app uses MongoDB. The cloud entry point, `public.js`, uses Cognito for sign-in and DynamoDB for saved plans. A fresh clone cannot run the cloud app without its separately configured AWS resources and private settings.
