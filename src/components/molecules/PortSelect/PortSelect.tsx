import { Input } from "../../atoms/Input/Input";

/** A port the object declares, with its name when it has one. */
export type NamedPort = { port: number; name?: string };

type Props = { ports: NamedPort[]; value: number; onChange: (port: number) => void };

/** The declared ports to pick from; a number to type when the object declares none. */
export function PortSelect({ ports, value, onChange }: Props) {
  if (ports.length === 0)
    return <Input type="number" min={1} max={65535} value={Number.isNaN(value) ? "" : value} onChange={(e) => onChange(e.target.valueAsNumber)} />;
  return (
    <select className="input" value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {ports.map(({ port, name }) => (
        <option key={`${port} ${name}`} value={port}>
          {name ? `${port} ${name}` : port}
        </option>
      ))}
    </select>
  );
}
