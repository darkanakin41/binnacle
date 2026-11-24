import { useState } from "react";
import { Input } from "../../atoms/Input/Input";

/** A port the object declares, with its name when it has one. */
export type NamedPort = { port: number; name?: string };

type Props = { ports: NamedPort[]; value: number; onChange: (port: number) => void };

const OTHER = "other";

/** The declared ports to pick from, then any other port to type: a pod can listen on ports it does not declare. */
export function PortSelect({ ports, value, onChange }: Props) {
  const [other, setOther] = useState(false);
  const number = (label?: string) => (
    <Input type="number" min={1} max={65535} aria-label={label} value={Number.isNaN(value) ? "" : value} onChange={(e) => onChange(e.target.valueAsNumber)} />
  );
  if (ports.length === 0) return number();
  return (
    <>
      <select
        className="input"
        value={other ? OTHER : value}
        onChange={(e) => {
          const picked = e.target.value;
          setOther(picked === OTHER);
          if (picked !== OTHER) onChange(Number(picked));
        }}
      >
        {ports.map(({ port, name }) => (
          <option key={`${port} ${name}`} value={port}>
            {name ? `${port} ${name}` : port}
          </option>
        ))}
        <option value={OTHER}>Other port...</option>
      </select>
      {other && number("Other remote port")}
    </>
  );
}
