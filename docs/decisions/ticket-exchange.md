# A ticket exchange the connection configures

## Context

A browser cannot put an `Authorization` header on a WebSocket, and a secret in the URL lands in access logs and history. ACP's remote-transport proposal (the Streamable HTTP & WebSocket transport RFD) leaves this open: authentication is "layered on top via HTTP headers, query parameters, or WebSocket subprotocols", and it defines no exchange. A server that wants a browser to authenticate has to invent one.

The usual shape needs nothing from the browser but `fetch`, which can send any header: the credential is `POST`ed to a ticket endpoint, which answers a single-use, seconds-lived ticket, and the socket offers the ticket as a subprotocol that the server echoes. [acp-demux](https://github.com/sparkprime/acp-demux) does exactly this, and nothing in the shape is particular to it. What is particular to it is its names: the endpoint `/ticket`, the answer `{"ticket": …}`, the subprotocol `acp-ticket.<value>`.

## Decision

The backend type is **Ticketed WebSocket** (`ticket`), set against **Simple WebSocket**: it is named for what the client does, not for a server. The three names are the connection's to set, in the dialog's Advanced section, which is there once a credential is chosen (`core/acp/transport/ticket-transport.ts`):

- **Ticket endpoint** — a path added to the connection URL's own, a whole `http(s)` URL for a server whose endpoint lives elsewhere, or empty to post to the connection's own path.
- **Ticket JSON path** — where the endpoint's JSON answer carries the ticket, read by the same dotted-path reader as the token endpoint's paths. It cannot be empty.
- **Subprotocol prefix** — what the ticket is appended to, to make the subprotocol the socket offers. Empty offers the bare ticket.

The fields start as acp-demux's values — real text, there to edit — so a connection to acp-demux changes nothing. Each value is stored and used exactly as it stands: an empty field is empty, not a default, and a stored connection from before the names were fields reads as acp-demux's. The names are not secrets and live in the shared document like the connection URL.

What stays fixed is the exchange's shape: a `POST` carrying the credential as `Authorization` (Basic or Bearer, by the credential chosen), a ticket fetched per socket and never reused, and a server that echoes the subprotocol. A server with a different shape is not served by renaming.

acp-demux is a default and a name in a hint. No behaviour depends on it, and the failures the exchange states point at the backend type and the Advanced names rather than at a product.

## Alternatives considered

- **A backend type named for the server.** It says which product the connection expects and nothing about what the client does, and a second server with the same shape would need a code change to be a choice at all.
- **A preset list, one entry per server.** A list to maintain, and the dialog would claim to know which products exist; three fields cover every server of this shape.
- **Empty fields that mean the default, with the defaults as placeholders.** A connection would store nothing for them, but the values in effect would show only once the field was emptied, and an empty field could never mean empty (a bare-ticket subprotocol, the connection's own path).
- **A template for the whole exchange** (method, headers, body, answer). It reaches more servers, but it is a small language for one shape that exists, and it needs a contract and documentation the three fields do not.
- **A deployer-supplied plugin.** The same plugin loader, versioned contract and deployment story that `docs/decisions/token-endpoint-auth.md` weighs and rejects for the same reason.
