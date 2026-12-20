import { updateExpertAttribution, validateExpertFiles, type ExpertPackage } from "./expert-package.js";

export type ExpertExportOptions = { creator?: string; license?: string | null };

export function prepareExpertExport(expert: ExpertPackage, ownerCreated: boolean, options: ExpertExportOptions) {
  const currentCreator = expert.metadata.creator ?? null;
  const currentLicense = expert.metadata.license ?? null;
  const canEditLicense = ownerCreated && currentLicense === null && !expert.files.some((file) => file.path === "LICENSE");
  const creator = ownerCreated && options.creator !== undefined ? options.creator.trim() || null : currentCreator;
  let license = currentLicense;
  if (canEditLicense) license = options.license === undefined ? "MIT" : options.license;
  const attribution = { creator, license, can_edit_creator: ownerCreated, can_edit_license: canEditLicense };
  if (!ownerCreated) return { package: expert, attribution };

  const files = updateExpertAttribution(expert, creator, license);
  if (license === "MIT" && !files.some((file) => file.path === "LICENSE")) {
    files.push({ path: "LICENSE", content: mitLicense(creator ?? "the creator of this plugin") });
  }
  return { package: validateExpertFiles(files), attribution };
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
