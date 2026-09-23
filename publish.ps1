cd core
npx tsc
npm publish --access public
cd ..
npx tsc -b cli
npm publish --access public -w @llangtop/pwiki-cli
npx tsc -b mcp
npm publish --access public -w @llangtop/pwiki-mcp
