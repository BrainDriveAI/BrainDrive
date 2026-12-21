import license from "./MIT-LICENSE.txt?raw";

export function LicenseText({ id, hidden }: { id?: string; hidden?: boolean }) {
  return (
    <pre id={id} hidden={hidden}
      className="mt-2 whitespace-pre-wrap rounded-lg border border-bd-border bg-bd-bg-primary p-3 font-sans text-sm leading-5 text-bd-text-primary">
      {license}
    </pre>
  );
}

export default function SoftwareLicense() {
  return (
    <details className="text-sm text-bd-text-secondary">
      <summary className="w-fit cursor-pointer text-bd-amber underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-bd-amber">
        Read the MIT License
      </summary>
      <LicenseText />
    </details>
  );
}
