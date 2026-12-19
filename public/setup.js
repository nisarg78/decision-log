// Temporary page for Task 1: proves the Worker, the static files and the database are wired up.
const status = document.getElementById("status");
try {
  const res = await fetch("/api/health");
  const body = await res.json();
  status.textContent = body.ok && body.database
    ? `Server and database are working (version ${body.version}).`
    : "The server answered, but the database isn't connected.";
} catch {
  status.textContent = "Can't reach the server.";
}
