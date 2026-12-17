// Experimental decoder grammar only. Do not rewrite model arguments or replace MCP validation.
const object = (properties, required) => ({type:"object", properties, required, additionalProperties:false});
const own = (o, k) => o != null && Object.hasOwn(o, k);
export function structural(schema, root = schema, seen = new Set()) {
  if (!schema || seen.has(schema)) throw Error("Unsupported or recursive tool schema");
  const stack = new Set(seen).add(schema);
  if (schema.$ref) {
    if (!schema.$ref.startsWith("#/")) throw Error("Non-local tool schema reference");
    const target = schema.$ref.slice(2).split("/").reduce((node, encoded) => {
      const key = encoded.replaceAll("~1","/").replaceAll("~0","~");
      if (!own(node,key)) throw Error("Unknown tool schema reference");
      return node[key];
    }, root);
    return structural(target, root, stack);
  }
  if (Object.hasOwn(schema, "enum")) return {type:schema.type, enum:schema.enum};
  switch (schema.type) {
    case "object":
      if (schema.additionalProperties !== false) throw Error("Expected closed tool object");
      return object(Object.fromEntries(Object.entries(schema.properties ?? {}).map(
        ([name, sub]) => [name, structural(sub, root, stack)])), schema.required ?? []);
    case "array": return {type:"array", items:structural(schema.items, root, stack)};
    case "boolean": case "string": case "integer": case "number": case "null": return {type:schema.type};
    default: throw Error("Unsupported tool schema type");
  }
}
export function outputFormat(mode, menu) {
  if (!["short-envelope","short-typed"].includes(mode)) return "json";
  const tools = JSON.parse(menu);
  const tool = (name,args) => object({name,arguments:args},["name","arguments"]);
  const final = object({final:{type:"string",minLength:1}},["final"]);
  if (mode === "short-envelope") return {anyOf:[
    tool({type:"string",enum:tools.map(t=>t.name)}, {type:"object",additionalProperties:true}), final]};
  return {anyOf:[...tools.map(t=>tool({type:"string",enum:[t.name]}, structural(t.inputSchema))), final]};
}
