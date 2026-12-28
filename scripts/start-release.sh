#!/bin/sh
set -eu
# Secret values are passed only at runtime via the host's env manager.
# Validate deployment boundary before performing migration or opening a port.
node --input-type=module -e '
 try { const p=process.env; const db=new URL(p.DATABASE_URL??""); const r=new URL(p.REDIS_URL??"");
 if(!/^[a-f0-9]{64}$/i.test(p.LIMITGATE_ADMIN_TOKEN??"")) throw Error("64 hex operator token required");
 if(!["postgres:","postgresql:"].includes(db.protocol)||["localhost","127.0.0.1"].includes(db.hostname)||db.searchParams.get("sslmode")!=="verify-full")throw Error("Dedicated remote PostgreSQL TLS verify-full required");
 if(p.LIMITGATE_EMBEDDED_REDIS==="1"){if(r.protocol!=="redis:"||r.hostname!=="127.0.0.1"||r.port!=="56379"||!["","/"].includes(r.pathname)||r.username||r.password||r.search)throw Error("Invalid embedded Redis URL");}else if(r.protocol!=="rediss:")throw Error("TLS Redis required");
 if((p.LIMITGATE_UPSTREAM_ORIGINS??"http://127.0.0.1:4101")!=="http://127.0.0.1:4101")throw Error("Only private mock upstream is allowed"); } catch { console.error("Invalid public deployment configuration"); process.exit(1); }
'
# Run only the repository migration, fail closed. Do not print connection URLs.
if ! npm run db:migrate >/tmp/limitgate-migrate.log 2>&1; then
  rm -f /tmp/limitgate-migrate.log
  echo "LimitGate database migration failed; check dedicated database settings in the private service console."
  exit 1
fi
rm -f /tmp/limitgate-migrate.log
exec node --import tsx apps/gateway/src/release.ts
