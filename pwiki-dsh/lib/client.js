window.__ModuleLoader__.load({
	id: "@llangtop/pwiki-dsh",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		//#region src/client/index.ts
		const inject = ["connection"];
		/** Browser half currently stays inert; the previous full-screen overlay was removed. */
		function apply(_ctx) {}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map