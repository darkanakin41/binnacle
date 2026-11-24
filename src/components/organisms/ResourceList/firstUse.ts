/** What an empty list of a kind means and where to read more, for the kinds a new cluster often has none of. */
export const FIRST_USE: Record<string, { text: string; docs: string }> = {
  "networking.k8s.io/NetworkPolicy": {
    text: "Without one, every pod can reach every other pod. A policy limits which pods and namespaces can talk to each other.",
    docs: "https://kubernetes.io/docs/concepts/services-networking/network-policies/",
  },
  "networking.k8s.io/Ingress": {
    text: "An Ingress routes HTTP traffic from outside the cluster to a Service, by host and path.",
    docs: "https://kubernetes.io/docs/concepts/services-networking/ingress/",
  },
  "/ResourceQuota": {
    text: "Without one, a namespace can use as much CPU, memory and objects as the cluster has. A quota caps the total.",
    docs: "https://kubernetes.io/docs/concepts/policy/resource-quotas/",
  },
  "/LimitRange": {
    text: "Without one, a container without requests or limits gets none. A LimitRange sets defaults and bounds per namespace.",
    docs: "https://kubernetes.io/docs/concepts/policy/limit-range/",
  },
  "policy/PodDisruptionBudget": {
    text: "Without one, a node drain can evict every replica of an app at once. A budget keeps a minimum running.",
    docs: "https://kubernetes.io/docs/concepts/workloads/pods/disruptions/",
  },
  "autoscaling/HorizontalPodAutoscaler": {
    text: "Without one, a workload keeps the replicas its spec sets. An autoscaler changes them with the load.",
    docs: "https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/",
  },
  "batch/CronJob": {
    text: "A CronJob runs a Job on a schedule, such as a backup every night.",
    docs: "https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/",
  },
};
