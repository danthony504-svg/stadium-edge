// Test-only backstop. Fixture fetch mocks can replace this function, but
// delegating to the original fetch is allowed only for loopback fixtures.
const fetchLoopback = globalThis.fetch;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!loopbackHosts.has(url.hostname)) {
    // Exit the test worker even if application code would catch a rejection.
    // Report only the hostname because query strings can contain secrets.
    console.error(`Offline API suite blocked outbound fetch to ${url.hostname}`);
    process.exit(1);
  }
  return fetchLoopback(input, { ...init, redirect: "error" });
};
