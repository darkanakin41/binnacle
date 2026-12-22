import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../../atoms/Button/Button";
import { Input } from "../../atoms/Input/Input";
import { Pill } from "../../atoms/Pill/Pill";
import { Tabs } from "../../molecules/Tabs/Tabs";
// The tables and links of the releases view, so both Helm views look alike.
import "../HelmReleases/HelmReleases.css";
import "./HelmRepositories.css";

/** An object that deploys from a repository, as the `helm_repositories` command lists it. */
export type User = { kind: string; namespace: string; name: string; chart: string; version: string };
/** A repository the cluster uses or the user added; `url` starts with oci:// for a registry. */
export type Repository = { name: string; url: string; added: boolean; users: User[] };
/** A chart of an HTTP repository, with its newest version. */
export type Chart = { name: string; version: string; appVersion: string; description: string; versions: number };
/** A version of a chart, newest first; an OCI tag has no date or app version. */
export type ChartVersion = { version: string; appVersion: string; created: string; description: string };
export type ChartFiles = { readme: string; values: string };
/** What runs a version of the selected chart: a Helm release, or an object that deploys it. */
export type ChartUse = { kind: string; namespace: string; name: string; version: string };

type Props = {
  cluster: string;
  /** Undefined while listed. */
  repositories?: Repository[];
  error?: string;
  /** The charts of each opened HTTP repository, by URL; undefined while read. */
  charts: Record<string, { charts?: Chart[]; error?: string }>;
  /** A repository node opened: its charts are wanted. */
  onOpen: (repository: Repository) => void;
  onRefresh: () => void;
  selected?: { url: string; chart: string };
  onSelect: (url: string, chart: string) => void;
  versions?: ChartVersion[];
  versionsError?: string;
  /** The version whose README and values show. */
  version?: string;
  onVersion: (version: string) => void;
  files?: ChartFiles;
  filesError?: string;
  usedBy: ChartUse[];
  /** Resolves once added; rejects with the reason. */
  onAdd: (name: string, url: string) => Promise<void>;
  onRemove: (url: string) => void;
  /** The username saved for a repository, or null. */
  savedUsername: (url: string) => Promise<string | null>;
  /** An empty password removes the saved credentials. */
  onSaveCredentials: (url: string, username: string, password: string) => Promise<void>;
};

const oci = (url: string) => url.startsWith("oci://");
const message = (reason: unknown) => (reason as { message?: string })?.message ?? String(reason);

/** The charts an OCI registry holds as far as the cluster says: it lists none itself. */
const usedCharts = (repository: Repository) => [...new Set(repository.users.map((user) => user.chart).filter(Boolean))].sort();

/** The chart repositories of a cluster as a tree, repositories then charts, and the detail of the chart selected. */
export function HelmRepositories(props: Props) {
  const { cluster, repositories, error, charts, onOpen, onRefresh, selected, onSelect, onAdd, onRemove } = props;
  const [open, setOpen] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [credentialsFor, setCredentialsFor] = useState<string>();
  const [typed, setTyped] = useState<Record<string, string[]>>({});

  const toggle = (repository: Repository) => {
    const opening = !open.includes(repository.url);
    setOpen(opening ? [...open, repository.url] : open.filter((url) => url !== repository.url));
    if (opening) onOpen(repository);
  };

  // The form shows under its repository, which opens for it.
  const askCredentials = (url: string) => {
    setCredentialsFor(url);
    const repository = repositories?.find((one) => one.url === url);
    if (repository && !open.includes(url)) toggle(repository);
  };

  const chartButton = (url: string, name: string, detail?: string) => (
    <li key={name}>
      <button type="button" className="hr-chart" aria-current={selected?.url === url && selected.chart === name ? "true" : undefined} onClick={() => onSelect(url, name)}>
        <span className="tl">{name}</span>
        {detail && <span className="faint">{detail}</span>}
      </button>
    </li>
  );

  return (
    <section className="hr" aria-label="Helm repositories" data-region="list" tabIndex={-1}>
      <header className="hr-head">
        <h1>
          Helm repositories <span className="faint">{cluster}</span>
        </h1>
        <Button size="sm" onClick={() => setAdding(!adding)} aria-expanded={adding}>
          Add repository
        </Button>
        <Button size="sm" onClick={onRefresh}>
          Refresh
        </Button>
      </header>
      {adding && <AddForm onAdd={(name, url) => onAdd(name, url).then(() => setAdding(false))} onCancel={() => setAdding(false)} />}
      <div className="hr-body">
        <nav className="hr-tree" aria-label="Repositories">
          {error ? (
            <p role="alert">{error}</p>
          ) : !repositories ? (
            <p className="faint">Reading the repositories...</p>
          ) : repositories.length === 0 ? (
            <p className="faint">No Argo CD Application or Flux object of this cluster deploys from a chart repository. Add one by hand.</p>
          ) : (
            <ul>
              {repositories.map((repository) => {
                const expanded = open.includes(repository.url);
                const listed = charts[repository.url];
                const id = `hr-${repository.url}`;
                return (
                  <li key={repository.url}>
                    <div className="hr-repo">
                      <button type="button" className="hr-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => toggle(repository)} title={repository.url}>
                        <svg className="ico sm chev" viewBox="0 0 16 16" aria-hidden="true">
                          <path d="m6.5 4.5 3.5 3.5-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span className="tl">{repository.name}</span>
                        <span className="faint">{oci(repository.url) ? "OCI" : repository.added ? "added" : `${repository.users.length} using`}</span>
                      </button>
                    </div>
                    <div id={id} className="hr-children" hidden={!expanded}>
                      <p className="hr-url mono">{repository.url}</p>
                      <div className="hr-actions">
                        <Button size="sm" variant="ghost" onClick={() => setCredentialsFor(repository.url)} aria-label={`Credentials of ${repository.name}`}>
                          Credentials
                        </Button>
                        {repository.added && (
                          <Button size="sm" variant="ghost" onClick={() => onRemove(repository.url)} aria-label={`Remove ${repository.name}`}>
                            Remove
                          </Button>
                        )}
                      </div>
                      {credentialsFor === repository.url && (
                        <CredentialsForm
                          repository={repository}
                          savedUsername={props.savedUsername}
                          onSave={(username, password) => props.onSaveCredentials(repository.url, username, password).then(() => setCredentialsFor(undefined))}
                          onCancel={() => setCredentialsFor(undefined)}
                        />
                      )}
                      {oci(repository.url) ? (
                        <>
                          <ul>{[...new Set([...usedCharts(repository), ...(typed[repository.url] ?? [])])].map((name) => chartButton(repository.url, name))}</ul>
                          <OpenChart
                            onOpen={(name) => {
                              setTyped({ ...typed, [repository.url]: [...(typed[repository.url] ?? []), name] });
                              onSelect(repository.url, name);
                            }}
                          />
                        </>
                      ) : listed?.error ? (
                        <Refused error={listed.error} onCredentials={() => askCredentials(repository.url)} />
                      ) : !listed?.charts ? (
                        <p className="faint">Reading index.yaml...</p>
                      ) : listed.charts.length === 0 ? (
                        <p className="faint">The repository holds no chart.</p>
                      ) : (
                        <ul>{listed.charts.map((chart) => chartButton(repository.url, chart.name, chart.version))}</ul>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>
        {selected ? (
          <ChartDetail {...props} selected={selected} onCredentials={() => askCredentials(selected.url)} />
        ) : (
          <p className="faint hr-empty">Select a chart to see its versions, README and default values.</p>
        )}
      </div>
    </section>
  );
}

function Refused({ error, onCredentials }: { error: string; onCredentials: () => void }) {
  return (
    <div className="hr-refused">
      <p role="alert">{error}</p>
      <Button size="sm" onClick={onCredentials}>
        Set credentials
      </Button>
    </div>
  );
}

function AddForm({ onAdd, onCancel }: { onAdd: (name: string, url: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    onAdd(name, url).then(
      () => setBusy(false),
      (reason) => {
        setBusy(false);
        setError(message(reason));
      },
    );
  };
  return (
    <form className="hr-form" aria-label="Add a repository" onSubmit={submit}>
      <label>
        Name <Input value={name} onChange={(e) => setName(e.target.value)} required spellCheck={false} />
      </label>
      <label>
        URL <Input className="wide" value={url} placeholder="https://charts.example.com or oci://registry/path" onChange={(e) => setUrl(e.target.value)} required spellCheck={false} />
      </label>
      <Button size="sm" variant="primary" type="submit" loading={busy}>
        Add
      </Button>
      <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
        Cancel
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function CredentialsForm(props: {
  repository: Repository;
  savedUsername: (url: string) => Promise<string | null>;
  onSave: (username: string, password: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { repository, savedUsername, onSave, onCancel } = props;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saved, setSaved] = useState<string | null>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    savedUsername(repository.url).then(
      (name) => {
        if (!current) return;
        setSaved(name);
        if (name) setUsername(name);
      },
      (reason) => current && setError(message(reason)),
    );
    return () => {
      current = false;
    };
  }, [repository.url, savedUsername]);
  const save = (secret: string) => {
    setBusy(true);
    onSave(username, secret).then(
      () => setBusy(false),
      (reason) => {
        setBusy(false);
        setError(message(reason));
      },
    );
  };
  return (
    <form
      className="hr-form"
      aria-label={`Credentials of ${repository.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        save(password);
      }}
    >
      <p className="faint">
        {saved ? `Saved for ${saved} in the OS keychain.` : "None saved."} The app sends them only to {repository.url}
        {oci(repository.url) ? " and its registry" : ""}, over HTTPS.
      </p>
      <label>
        Username <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>
      <label>
        Password or token <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" required />
      </label>
      <Button size="sm" variant="primary" type="submit" loading={busy}>
        Save
      </Button>
      {saved && (
        <Button size="sm" variant="danger" type="button" onClick={() => save("")} disabled={busy}>
          Forget
        </Button>
      )}
      <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
        Cancel
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function OpenChart({ onOpen }: { onOpen: (name: string) => void }) {
  const [name, setName] = useState("");
  return (
    <form
      className="hr-open"
      aria-label="Open a chart by name"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) onOpen(name.trim());
        setName("");
      }}
    >
      <Input value={name} placeholder="Chart name" aria-label="Chart name" onChange={(e) => setName(e.target.value)} spellCheck={false} />
      <Button size="sm" type="submit">
        Open
      </Button>
    </form>
  );
}

function ChartDetail(props: Props & { selected: { url: string; chart: string }; onCredentials: () => void }) {
  const { selected, versions, versionsError, version, onVersion, files, filesError, usedBy, onCredentials } = props;
  const [tab, setTab] = useState<"versions" | "readme" | "values">("versions");
  const users = (of: string) => usedBy.filter((use) => use.version === of);
  return (
    <section className="hr-detail" aria-label={`Chart ${selected.chart}`}>
      <header className="hr-head">
        <h2>
          {selected.chart} <span className="faint mono">{selected.url}</span>
        </h2>
      </header>
      {usedBy.length > 0 && (
        <ul className="hr-users" aria-label="Used by">
          {usedBy.map((use) => (
            <li key={`${use.kind} ${use.namespace} ${use.name}`}>
              {use.kind} <b>{use.name}</b> <span className="faint">in {use.namespace}</span> <span className="mono">{use.version || "latest"}</span>
            </li>
          ))}
        </ul>
      )}
      {versionsError ? (
        <Refused error={versionsError} onCredentials={onCredentials} />
      ) : (
        <Tabs
          label="Chart"
          tabs={[
            { value: "versions", label: "Versions", count: versions?.length },
            { value: "readme", label: "README" },
            { value: "values", label: "Default values" },
          ]}
          value={tab}
          onChange={setTab}
        >
          {tab === "versions" ? (
            !versions ? (
              <p className="faint">Reading the versions...</p>
            ) : (
              <table className="helm-table" aria-label="Versions">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>App version</th>
                    <th>Created</th>
                    <th>In use</th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map((one) => (
                    <tr key={one.version} className={one.version === version ? "sel" : undefined}>
                      <td>
                        <button type="button" className="helm-name" aria-pressed={one.version === version} onClick={() => onVersion(one.version)}>
                          {one.version}
                        </button>
                      </td>
                      <td>{one.appVersion}</td>
                      <td>{one.created.slice(0, 10)}</td>
                      <td>
                        {users(one.version).length > 0 && (
                          <Pill status="ok">{users(one.version).map((use) => use.name).join(", ")}</Pill>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : filesError ? (
            <Refused error={filesError} onCredentials={onCredentials} />
          ) : !files ? (
            <p className="faint">{version ? `Reading ${version}...` : "Select a version."}</p>
          ) : (
            <>
              <p className="faint">Version {version}</p>
              {/* Untrusted text from the repository: shown as text, never as HTML. */}
              <pre className="hr-text">
                {(tab === "readme" ? files.readme : files.values) || (tab === "readme" ? "The chart has no README." : "The chart has no values.yaml.")}
              </pre>
            </>
          )}
        </Tabs>
      )}
    </section>
  );
}
