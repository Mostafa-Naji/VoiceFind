# Security and privacy

## What leaves the browser

Import runs on the device. The app stores chat metadata, voice attachments and transcripts in IndexedDB. The GitHub edition has no administrator dashboard or ZIP upload endpoint.

Cloud indexing is optional. The browser sends the user-supplied key in the `x-voicefind-cloud-key` request header to the same-origin Worker. The Worker forwards the credential as an authorization header to the AssemblyAI EU endpoint. It processes individual recordings, job identifiers and transcript responses. Anyone operating the server is inside this trust boundary.

The browser keeps the key in tab session storage. A SHA-256 fingerprint can persist locally for matching pending jobs to the correct key. A tab session may survive a browser restore. Remove the key in settings when no jobs or cleanup requests remain. Avoid shared browser profiles.

## Deletion and retention

Removing a chat deletes its local data. Remote cleanup requests can be delayed by network or credential problems. Check the cleanup status before clearing storage, and use your provider account to verify remote retention if needed. Removing the local chat does not erase the original WhatsApp export.

## Running an instance

- Serve over HTTPS outside local development. Avoid logging request headers, audio, transcripts or response bodies. Redact both the custom key header and Authorization in proxies and error reporting.
- Configure request limits and abuse protection before exposing an instance to the public. Use the same origin for the UI and API.
- Keep personal exports, keys, media, browser profiles, network captures and local configuration out of Git. Review the staged diff before pushing.
- If a key is exposed, revoke or rotate it at the provider and review usage. Removing a file from the latest commit cannot undo earlier exposure.

## Reporting

Use GitHub private vulnerability reporting if enabled, or contact the maintainer privately. Send a minimal reproduction with synthetic data. Never post real chat exports, recordings or API keys in an issue.
