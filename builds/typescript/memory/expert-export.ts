import { applyEdits, modify } from "jsonc-parser";
import { isMap, parseDocument } from "yaml";

import { validateExpertFiles, type ExpertFile, type ExpertPackage } from "./expert-package.js";

export type ExpertExportOptions = { creator?: string; license?: string | null };

export function prepareExpertExport(expert: ExpertPackage, ownerCreated: boolean, options: ExpertExportOptions) {
  const currentCreator = expert.manifest.author?.name ?? null;
  const currentLicense = expert.manifest.license ?? null;
  const canEditLicense = ownerCreated && currentLicense === null && !expert.files.some((file) => file.path === "LICENSE");
  const creator = ownerCreated && options.creator !== undefined ? options.creator.trim() || null : currentCreator;
  let license = currentLicense;
  if (canEditLicense) license = options.license === undefined ? "MIT" : options.license;
  const attribution = { creator, license, can_edit_creator: ownerCreated, can_edit_license: canEditLicense };
  if (!ownerCreated) return { package: expert, attribution };

  const skillPaths = new Set(expert.skills.map((skill) => skill.path));
  const files = expert.files.map((file) => {
    if (file.path === "plugin.json") {
      let content = file.content;
      const formattingOptions = { tabSize: 2, insertSpaces: true, eol: content.includes("\r\n") ? "\r\n" : "\n" };
      if (creator !== currentCreator) {
        content = applyEdits(content, modify(content, ["author", "name"], creator ?? undefined, { formattingOptions }));
      }
      if (license !== currentLicense) {
        content = applyEdits(content, modify(content, ["license"], license, { formattingOptions }));
      }
      return { ...file, content };
    }
    return license && skillPaths.has(file.path) ? addSkillLicense(file, license) : file;
  });
  if (license === "MIT" && !files.some((file) => file.path === "LICENSE")) {
    files.push({ path: "LICENSE", content: mitLicense(creator ?? "the creator of this plugin") });
  }
  return { package: validateExpertFiles(files), attribution };
}

function addSkillLicense(file: ExpertFile, license: string): ExpertFile {
  const header = /^---(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(file.content);
  if (!header) return file;
  const newline = header[1]!;
  const yaml = header[2]!;
  const document = parseDocument(yaml);
  const map = document.contents;
  if (!isMap(map) || !map.range || document.has("license")) return file;

  const field = `license: ${JSON.stringify(license)}`;
  const start = map.range[0];
  const opening = 3 + newline.length;
  // Insert one frontmatter field without rewriting the existing YAML or skill body.
  const indent = /^ */u.exec(yaml.slice(yaml.lastIndexOf("\n", start - 1) + 1))?.[0] ?? "";
  const offset = opening + start + (map.flow ? 1 : 0);
  const insertion = map.flow ? `${field}, ` : `${field}${newline}${indent}`;
  return { ...file, content: file.content.slice(0, offset) + insertion + file.content.slice(offset) };
}

function mitLicense(creator: string): string {
  return `MIT License

Copyright (c) ${new Date().getUTCFullYear()} ${creator}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
}
