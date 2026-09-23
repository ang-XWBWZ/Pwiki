import { t as PwikiGateway } from "./remote-B2gFrugg.js";
//#region lib/types/host-plugin.js
const name = "pwiki-dsh";
const inject = ["tools"];
/** Static Host package entry. PwikiGateway owns the Service and Typert Remote face. */
function apply(ctx, config = {}) {
	new PwikiGateway(ctx, config);
}
//#endregion
export { apply, inject, name };
