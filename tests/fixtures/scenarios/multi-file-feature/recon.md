# Codebase impact report
## Relevant files
- src/handler.js:3 `handle(path, query)` routes '/greet' to `greeting()`; unknown paths 404.
- src/messages.js:1 `greeting(name)` builds the message.
## Execution path(s)
- handle('/greet', {name}) -> greeting(name) -> {status:200, body}.
## Existing patterns and utilities to reuse
- Message builders live in src/messages.js; routes are if-branches in handle().
## Relevant tests and validation commands
- test/handler.test.js; npm test.
## Narrowest viable change boundary
- Add farewell() to messages.js and one branch in handle().
## Regression risks and hidden coupling
- 404 fallthrough must still work for unknown paths.
