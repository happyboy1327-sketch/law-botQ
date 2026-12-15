# Vercel / Firebase setup

## Vercel environment variables

Set these for **Production**, and also Preview if you use preview deployments:

- `VITE_MYAPIfuck`: the Web API key from Firebase Project settings → General → Your apps → Web app.
- `GEMINI_API_KEY`: the Gemini API key from Google AI Studio.
- `GEMINI_MODEL` (optional): defaults to `gemini-3.8-flash`.

The server endpoint also temporarily accepts the existing `VITE_Geminifuck` variable for compatibility. After setting `GEMINI_API_KEY`, remove `VITE_Geminifuck` from Vercel so the Gemini secret is not bundled into browser JavaScript.

After changing environment variables, redeploy the Vercel project.

The Law.go.kr OC ID is entered in the app. Requests to Law.go.kr now pass through `/api/law` to avoid browser CORS restrictions. Gemini requests pass through `/api/generate-quiz`; the Gemini key stays on the server.

## Firebase Authentication

In Firebase Console → Authentication → Sign-in method, enable **Anonymous** sign-in.

In Firebase Console → Authentication → Settings → Authorized domains, add the deployed Vercel hostname (for example, `your-project.vercel.app`).

## Firestore security rules

Publish the contents of `firestore.rules` in Firebase Console → Firestore Database → Rules.

These rules allow signed-in users to read published quizzes and write quiz records; wrong-answer notes are private to the authenticated user who owns them.

## Important

The code changes do not automatically modify Firebase Console settings or Vercel environment variables. Those account-level settings must be applied in their respective dashboards.
