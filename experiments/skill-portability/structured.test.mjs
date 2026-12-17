import assert from "node:assert/strict";
import test from "node:test";
import { structural, outputFormat } from "./structured.mjs";

const args = {
  type:"object", additionalProperties:false, required:["id"], properties:{
    id:{type:"string",pattern:"[a-z]+"},
    alias:{$ref:"#/properties/id",description:"Alias"},
    done:{type:"boolean"}, kind:{type:"string",enum:["x","y"]},
    list:{type:"array",items:{type:"integer",minimum:1}}
  },
};
const menu = JSON.stringify([{name:"foo",inputSchema:args},{name:"bar",inputSchema:args}]);
test("projection resolves local references, preserves shapes, and leaves semantics to MCP", () => {
  assert.deepEqual(structural(args),{
    type:"object",additionalProperties:false,required:["id"],properties:{
      id:{type:"string"},alias:{type:"string"},done:{type:"boolean"},
      kind:{type:"string",enum:["x","y"]},list:{type:"array",items:{type:"integer"}}
    },
  });
  assert.throws(()=>structural({$ref:"https://example.com"}),/Non-local/);
  assert.throws(()=>structural({$ref:"#/x",x:{$ref:"#/x"}}),/recursive/);
  assert.throws(()=>structural({type:"object",additionalProperties:true}),/closed/);
});
test("free JSON, envelope-only, and typed arms differ only in format", () => {
  assert.equal(outputFormat("short",menu),"json");
  const e=outputFormat("short-envelope",menu).anyOf;
  const t=outputFormat("short-typed",menu).anyOf;
  assert.deepEqual(e[0].properties.name.enum,["foo","bar"]);
  assert.equal(e[0].properties.arguments.additionalProperties,true);
  assert.deepEqual(t.map(v=>v.properties.name?.enum ?? v.required),[["foo"],["bar"],["final"]]);
  assert.deepEqual(t[0].properties.arguments,structural(args));
  assert.deepEqual(t.at(-1),e.at(-1));
});
