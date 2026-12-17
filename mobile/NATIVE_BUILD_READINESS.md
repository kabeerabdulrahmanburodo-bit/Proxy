# Native build readiness

Last inspected: 11 December 2026.

## Repository configuration already present

- Expo SDK 54 app configuration is in `app.json`.
- `expo-dev-client` is already declared in `package.json` (`~6.0.20`).
- `eas.json` already defines internal development, preview and production profiles.
- The development profile already sets `developmentClient: true`.

Do not repeat the dependency/profile setup. The remaining EAS bootstrap is account- and project-specific.

## Remaining project-owner steps

From `mobile/`:

1. Authenticate using the Expo account that owns PROXY: `npx eas-cli@latest login`.
2. Initialize/link the project: `npx eas-cli@latest init`. Select the existing PROXY EAS project if one already exists; do not create a duplicate.
3. Review the generated `extra.eas.projectId` in `app.json` and commit that non-secret identifier.
4. Confirm the configured iOS bundle identifier (`com.proxy.social`) and Android application ID (`com.proxy.social`) are available to this app. Configure signing through EAS; never commit signing credentials or provisioning files.
5. Build the development client: `npx eas-cli@latest build --profile development --platform all`.
6. Install the resulting builds on physical devices and verify Expo Router, expo-video, media picking, notifications and Supabase auth.

## What is not yet implemented or verified

- No EAS project ID is currently present in `app.json`; this repository alone cannot establish account ownership or initialize the cloud project.
- No cloud build or physical-device verification is claimed.
- Uploads currently use the JavaScript TUS queue. They can resume when the app is active, but are not guaranteed to continue while iOS/Android suspends or terminates the app.
- Native background transfer still needs an iOS background URLSession integration and an Android WorkManager integration, with durable mapping between native task IDs and TUS upload URLs/offsets. The implementation must preserve the existing authenticated TUS endpoint and must not place access tokens or service-role credentials in logs or persisted task metadata.
- Live Supabase migration/Storage/RLS verification remains a separate deployment task.

Do not claim OS-managed background uploads until interrupted-transfer recovery has been exercised on physical iOS and Android devices.
