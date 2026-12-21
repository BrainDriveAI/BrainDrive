import license from "./MIT-LICENSE.txt?raw";

export default function SoftwareLicense() {
  return (
    <details className="text-sm text-bd-text-secondary">
      <summary className="w-fit cursor-pointer text-bd-amber underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-bd-amber">
        Read the MIT License
      </summary>
      <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-5">{license}</pre>
    </details>
  );
}
