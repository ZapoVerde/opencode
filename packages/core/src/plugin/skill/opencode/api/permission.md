# permission

## GET /api/permission/request

Retrieve pending permission requests for a location.

Returns: `{ location: Location.PublicRef; data: Permission.Request[] }`

## Types

- `Location.PublicRef`: `{ directory: string }`
- `Permission.Request`: `{ id: string; sessionID: string; action: string; resources: string[]; save?: string[]; scope?: Permission.Scope; metadata?: Record<string, unknown>; source?: Permission.Source; message?: string }`
- `Permission.Scope`: `{ id: string; label: string; resources: string[] }`
- `Permission.Source`: `{ type: "tool"; messageID: string; id: string }`
