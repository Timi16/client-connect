#!/usr/bin/env bash
# Reads a password on stdin and prints salt:hash for OPERATOR_PASSWORD_HASH.
set -euo pipefail
docker run --rm -i --network none --entrypoint node ghcr.io/ylianst/meshcentral:1.3.2-slim -e '
const c=require("crypto"),p=require("fs").readFileSync(0,"utf8").replace(/\r?\n$/,"");
if(p.length<8){console.error("Use at least 8 characters.");process.exit(1)}
const s=c.randomBytes(16);console.log(s.toString("hex")+":"+c.scryptSync(p,s,32).toString("hex"));'
