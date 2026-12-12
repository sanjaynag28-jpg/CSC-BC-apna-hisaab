node --check extension/csp-content.js; $exit = $LASTEXITCODE; Write-Host "EXIT=$exit"; if ($exit -eq 0) { Write-Host "SYNTAX OK" } else { Write-Host "SYNTAX FAIL" }
