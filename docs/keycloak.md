# Keycloak

Authentication is optional. Without `auth.enabled: true`, existing anonymous access is preserved.
Copy the `auth` section from `config.example.yaml` into your runtime configuration (`WS_SCRCPY_CONFIG` environment variable; see README for configuration loading).

1. Create a confidential OpenID Connect client, enable Client authentication and Standard flow. Set PKCE to S256.
2. Set the exact valid redirect URI to `https://devices.example.com/auth/callback`. Set `publicUrl` to the external application origin. HTTPS is required except localhost development.
3. Create **client roles** `admin` and `user` and assign them to users. Ensure the client role mapper includes `resource_access.<clientId>.roles` in access tokens and introspection. Users without either role cannot log in. Admin wins when both roles are present.
4. Set the realm URL (`issuer`), client ID, client secret, public URL and writable permissions file in the server configuration. Keep the configuration and permissions file outside the static public directory and out of version control.
5. Log in as an administrator and open **Настройки доступа** from the user menu. Select a previously logged-in user or paste their immutable Keycloak User ID (`sub`). Enter allowed ADB serials / iOS UDIDs, one per line. Save. Empty grants deny all devices. Administrators can access all devices. Users do not have permission to add network ADB devices or terminate servers by PID.

The server filters device lists and checks stream, shell, file, WDA and device-command access. Changes close existing user connections; reload the page to obtain a fresh list. Permissions are stored atomically in the configured JSON file and survive restarts. User names are recorded with permission saves; users can always be assigned by Keycloak User ID before their first login.

Login uses Authorization Code with PKCE and token introspection on the server. Tokens and the client secret are never sent to browser JavaScript. A random HttpOnly SameSite cookie identifies an in-memory session. Sessions end at access-token expiry; log in again to renew. Role changes take effect on the next login, at latest after the existing access token expires. Logout ends the local session and its sockets; the Keycloak SSO session remains active. Server restarts end all sessions. Use one application instance with this file-backed permission store.

When authentication is enabled, remote tracker announcements are disabled: device permissions cover this server's local devices. Android video is routed through the authenticated ADB proxy, including WebRTC. The application restarts Android scrcpy servers with listening on device network interfaces disabled. Do not expose ADB, scrcpy device ports, WDA or other raw device services to users' networks: those services have their own access model and can bypass the web server. Bind/firewall them appropriately. Reverse proxies must preserve cookies, Origin and WebSocket upgrades and forward to this application on a private interface.

Keycloak endpoint reference: https://www.keycloak.org/securing-apps/oidc-layers

## Profile avatar

The user card uses the `name` and `picture` claims from token introspection. Map your Keycloak user attribute containing the avatar URL to the `picture` claim (String), with **Add to token introspection** enabled. Use an HTTPS URL accessible by the browser. Without a picture, or if the image fails to load, the card displays initials. Log in again after updating profile mappers.

The dropdown shows the user role and the `email` claim from introspection. The login requests the `email` scope; ensure its mapper includes the claim in token introspection.

Access settings open in a modal on the main page. The legacy `/auth/admin` URL redirects to the main page with the dialog open.
