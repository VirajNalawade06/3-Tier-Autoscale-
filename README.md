# 3-Tier Autoscaling Demo on EKS

Frontend (nginx) → Backend (Node/Express) → Postgres, deployed to AWS EKS,
with autoscaling tuned to react as fast as Kubernetes realistically allows.

## Important: reading the "300% in under 3 seconds" target honestly

Kubernetes was not built for 3-second reaction times, and you should expect
pushback from anyone who's run it in production. Three things eat the budget:

| Step | Typical time | Why |
|---|---|---|
| Metric detection | 15s (HPA) / 1-2s (KEDA, as configured here) | HPA's metrics-server sync defaults to 15s; KEDA can poll a custom endpoint much faster |
| Node provisioning (if needed) | 30-90s | EC2 launch + kubelet join - this is the killer |
| Pod scheduling | instant *if* capacity exists, else waits on the above | |
| Image pull | 0s if cached on the node, else 5-30s+ | |
| Container start + readiness | 1-5s for a small app | |

**The only way to get close to 3 seconds is to eliminate the slow steps in
advance**, not to make them faster in the moment. That's what this setup
does:

1. **Detection** — KEDA polls the backend's own `/api/metrics` endpoint every
   2 seconds (`05-keda-backend.yaml`), instead of waiting on HPA's default
   15s metrics-server cycle.
2. **Node capacity** — `07-capacity-buffer.yaml` keeps low-priority placeholder
   pods running that reserve spare CPU/memory on existing nodes. When real
   pods need to scale up, the scheduler preempts these placeholders in
   milliseconds, so you're not waiting on Karpenter to launch a new EC2
   instance (which alone takes 30-90s).
3. **Image pull** — small Alpine-based images (~80-150MB), `imagePullPolicy:
   IfNotPresent`, and a warm baseline replica count so most nodes already
   have the image cached.
4. **Startup + readiness** — the backend has no slow init; readiness probe
   checks every 1s with a 2-failure threshold, so a healthy pod is marked
   Ready within ~1-2s of starting.
5. **HPA/KEDA behavior** — `stabilizationWindowSeconds: 0` and a `Percent:
   300` scale-up policy mean the very first detection cycle is allowed to
   triple replica count, with no smoothing delay.

Realistically, expect **3–8 seconds** end-to-end with this design under
good conditions (image already cached, buffer capacity available), and
30–90+ seconds for the rare case where the buffer is exhausted and a new
node has to launch. If you need a hard, guaranteed <3s SLA, that points
toward a different architecture entirely — e.g. always running at peak
capacity, or scaling at a load-balancer/serverless layer instead of via
pod creation.

## Prerequisites

- An EKS cluster (1.29+) with:
  - AWS Load Balancer Controller installed (for the ALB Ingress)
  - [Karpenter](https://karpenter.sh/) installed (for node-level scaling)
  - [KEDA](https://keda.sh/) installed: `helm install keda kedacore/keda -n keda --create-namespace`
  - `gp3` EBS StorageClass available (default on most EKS setups)
- `kubectl`, `docker`, and an ECR repo to push images to
- (Optional) [`k6`](https://k6.io/) for load testing

## 1. Build and push images

```bash
export ECR_REPO=<your-account>.dkr.ecr.<region>.amazonaws.com
aws ecr get-login-password --region <region> | docker login --username AWS --password-stdin $ECR_REPO

docker build -t $ECR_REPO/three-tier-backend:latest ./backend
docker push $ECR_REPO/three-tier-backend:latest

docker build -t $ECR_REPO/three-tier-frontend:latest ./frontend
docker push $ECR_REPO/three-tier-frontend:latest
```

Then replace `<YOUR_ECR_REPO>` in `k8s/02-backend.yaml` and
`k8s/03-frontend.yaml` with `$ECR_REPO`.

Also replace `<YOUR_CLUSTER_NAME>` in `k8s/06-karpenter-nodepool.yaml` with
your actual EKS cluster name.

## 2. Deploy

```bash
kubectl apply -f k8s/00-namespace.yaml
kubectl apply -f k8s/01-postgres.yaml
kubectl apply -f k8s/02-backend.yaml
kubectl apply -f k8s/03-frontend.yaml
kubectl apply -f k8s/04-hpa-frontend.yaml
kubectl apply -f k8s/05-keda-backend.yaml
kubectl apply -f k8s/06-karpenter-nodepool.yaml
kubectl apply -f k8s/07-capacity-buffer.yaml
```

Wait for everything to come up:

```bash
kubectl get pods -n three-tier-demo -w
```

Get the ALB address:

```bash
kubectl get ingress -n three-tier-demo
```

## 3. Watch it scale

Open three terminals:

```bash
# Terminal 1
kubectl get hpa -n three-tier-demo -w

# Terminal 2
kubectl get pods -n three-tier-demo -l app=backend -w

# Terminal 3 - generate the burst
k6 run -e TARGET_URL=http://<your-alb-address> load-test/k6-script.js
```

You should see backend replica count jump from its baseline (4) toward 12-16
(300% increase) within a few seconds of the load spike in the k6 script, then
scale back down ~60-120s after load drops (deliberately slow, to avoid
flapping).

## Notes on the DB tier

Postgres is a single StatefulSet replica - it is **not** horizontally
autoscaled, since a single writable Postgres instance can't simply be
"scaled out" the way stateless tiers can. For real workloads needing DB-tier
scaling under load, look at: read replicas (for read-heavy traffic), Amazon
RDS/Aurora (managed scaling), or connection pooling (PgBouncer) so backend
scale-up doesn't exhaust DB connections. None of that is wired up here to
keep the demo focused.

## Tuning for your real numbers

- `minReplicaCount` / baseline replica counts: set to comfortably cover
  normal traffic so scaling is for *bursts*, not baseline.
- `capacity-buffer` replica count and resource requests: size this to match
  your single largest expected burst, on the instance types in your
  NodePool.
- KEDA `pollingInterval`: 2s here; going much lower increases load on
  whatever you're polling and gives diminishing returns once you're already
  faster than scheduling/startup time.
