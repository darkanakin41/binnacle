import type { ReactNode } from "react";
import { StatusIcon } from "../../atoms/StatusIcon/StatusIcon";
import { ManagedBy } from "../../molecules/ManagedBy/ManagedBy";
import { DetailHeader } from "../DetailHeader/DetailHeader";
import { age } from "../ResourceList/columns";
import { related, summaryStatus, type KubeObject, type Ref } from "./summary";
import "./ResourceDetail.css";

export type ObjectEvent = { type: string; reason: string; message: string; count: number; last: string };
/** As `resource_detail` returns it; `events` is null when the user may not list them. */
export type Detail = { object: KubeObject; events: ObjectEvent[] | null };

type Props = {
  kind: string;
  name: string;
  /** Undefined while it loads. */
  detail?: Detail;
  error?: string;
  /** Opens the detail of an object this one links to. */
  onOpen: (ref: Ref) => void;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="sect" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** The detail of any kind: the shared header, then its conditions, related objects, metadata and events. */
export function ResourceDetail({ kind, name, detail, error, onOpen }: Props) {
  const object = detail?.object;
  const summary = object && summaryStatus(object);
  const refs = object ? related(object) : [];
  const controller = object?.metadata.ownerReferences?.find((owner) => owner.controller);
  const created = object?.metadata.creationTimestamp;
  const meta = [object?.metadata.namespace, object?.spec?.nodeName, object?.status?.podIP, created && `created ${age(created)} ago`];

  return (
    // The YAML (#20) and events (#21) views join the overview below as tabs.
    <section className="detail" aria-label={`${kind} ${name}`} data-region="detail">
      <DetailHeader
        kind={kind}
        name={name}
        loading={!object && !error}
        status={summary?.status}
        reason={summary?.reason}
        meta={meta.filter((m): m is string => !!m)}
        provenance={
          controller && (
            <ManagedBy
              rows={[{ term: "Managed by", chain: [controller], confidence: "high", source: "ownerReference" }]}
              onOpen={(owner) => onOpen(refs.find((ref) => ref.kind === owner.kind && ref.name === owner.name)!)}
            />
          )
        }
      />
      {error && (
        <p className="detail-error" role="alert">
          {error}
        </p>
      )}
      {detail && <Overview detail={detail} refs={refs} onOpen={onOpen} />}
    </section>
  );
}

function Overview({ detail: { object, events }, refs, onOpen }: { detail: Detail; refs: Ref[]; onOpen: (ref: Ref) => void }) {
  const { metadata, status } = object;
  return (
    // Focusable, so the keyboard reaches and scrolls it.
    <div className="dbody" tabIndex={0}>
      {status?.conditions && status.conditions.length > 0 && (
        <Section title="Conditions">
          <dl className="kv">
            {status.conditions.map((condition) => (
              <div key={condition.type} className="kv-row">
                <dt>{condition.type}</dt>
                <dd title={condition.message}>
                  {condition.status}
                  {condition.reason && ` ${condition.reason}`}
                  {condition.message && <span className="faint"> {condition.message}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      {refs.length > 0 && (
        <Section title="Related">
          <div className="chain">
            {refs.map((ref) => (
              <button key={`${ref.kind}/${ref.name}`} type="button" className="link" onClick={() => onOpen(ref)}>
                <span className="k">{ref.kind}</span> {ref.name}
              </button>
            ))}
          </div>
        </Section>
      )}
      <Section title="Metadata">
        <dl className="kv">
          {Object.entries({ Created: metadata.creationTimestamp, UID: metadata.uid }).map(
            ([term, value]) =>
              value && (
                <div key={term} className="kv-row">
                  <dt>{term}</dt>
                  <dd>{value}</dd>
                </div>
              ),
          )}
          {metadata.labels && (
            <div className="kv-row">
              <dt>Labels</dt>
              <dd className="labels">
                {Object.entries(metadata.labels).map(([key, value]) => (
                  <span key={key} className="lbl">
                    {key}={value}
                  </span>
                ))}
              </dd>
            </div>
          )}
          {Object.entries(metadata.annotations ?? {}).map(([key, value]) => (
            <div key={key} className="kv-row">
              <dt title={key}>{key}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title="Events">
        {events === null ? (
          <p className="faint">You cannot list the events of this object.</p>
        ) : events.length === 0 ? (
          <p className="faint">No events.</p>
        ) : (
          <ul className="events">
            {events.map((event, i) => (
              <li key={i} className="evline">
                {event.type === "Warning" ? <StatusIcon status="pend" label="Warning" small /> : <span />}
                <span className="m">
                  <b>{event.reason}</b> {event.message}
                </span>
                <span className="faint">
                  {age(event.last)}
                  {event.count > 1 && ` x${event.count}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
