param([switch]$Publish)
if (-not $Publish) {
    throw "Usage: .\publish.ps1 -Publish (publishes all five workspaces to npm)"
}
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "Build failed (exit $LASTEXITCODE)" }
    foreach ($workspace in @("core", "api", "cli", "mcp", "webpage")) {
        npm.cmd publish -w $workspace --access public --registry=https://registry.npmjs.org/
        if ($LASTEXITCODE -ne 0) { throw "Publish stopped at $workspace (exit $LASTEXITCODE)" }
    }
} finally {
    Pop-Location
}
