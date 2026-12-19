import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, Copy, KeyRound, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

function statusLabel(status: string) {
  switch (status) {
    case "active":
      return "Active";
    case "revoked":
      return "Revoked";
    case "expired":
      return "Expired";
    case "idle_timeout":
      return "Idle timeout";
    default:
      return status;
  }
}

function formatDate(ms: number) {
  return new Date(ms).toLocaleDateString();
}

export default function ApiKeys() {
  const navigate = useNavigate();
  const keys = useQuery(api.apiKeys.list, { numItems: 50 });
  const createKey = useMutation(api.apiKeys.create);
  const refreshKey = useMutation(api.apiKeys.refresh);
  const revokeKey = useMutation(api.apiKeys.revoke);

  const [name, setName] = useState("");
  const [busy, setBusy] = useState<
    | { kind: "create" }
    | { kind: "refresh" | "revoke"; keyId: string }
    | null
  >(null);
  const [newToken, setNewToken] = useState<{
    keyId: string;
    token: string;
    message: string;
  } | null>(null);
  const creating = busy?.kind === "create";

  const copyToken = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      toast.success("Token copied.");
    } catch {
      toast.error("Could not copy the token. Select it and copy by hand.");
    }
  };

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error("Enter a name for the key.");
      return;
    }
    if (busy) return;
    setBusy({ kind: "create" });
    try {
      const created = await createKey({ name: trimmed });
      setNewToken({
        keyId: created.keyId,
        token: created.token,
        message: `New key "${trimmed}" created.`,
      });
      setName("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the key.");
    } finally {
      setBusy(null);
    }
  };

  const handleRefresh = async (keyId: string, keyName: string) => {
    if (busy) return;
    setBusy({ kind: "refresh", keyId });
    try {
      const result = await refreshKey({ keyId });
      if (!result.ok) {
        toast.error(`Could not refresh the key (${result.reason}).`);
        return;
      }
      setNewToken({
        keyId: result.keyId,
        token: result.token,
        message: `New token for "${keyName}". The old token no longer works.`,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not refresh the key.");
    } finally {
      setBusy(null);
    }
  };

  const handleRevoke = async (keyId: string, keyName: string) => {
    if (busy) return;
    if (!window.confirm(`Revoke "${keyName}"? It will stop working at once.`)) {
      return;
    }
    setBusy({ kind: "revoke", keyId });
    try {
      await revokeKey({ keyId });
      setNewToken((current) => (current?.keyId === keyId ? null : current));
      toast.success("API key revoked.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke the key.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-4 py-8">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <KeyRound className="size-5 text-primary" />
          <h1 className="text-xl font-bold tracking-tight">API keys</h1>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="cursor-pointer"
          onClick={() => navigate("/dashboard")}
        >
          <ArrowLeft className="size-4" />
          Back to chat
        </Button>
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Create a key</CardTitle>
          <CardDescription>
            Give the key a name so you can recognize it later. You will see the
            token once.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Key name (for example, Production app)"
              aria-label="Key name"
              maxLength={100}
              disabled={busy !== null}
            />
            <Button
              type="submit"
              className="cursor-pointer"
              disabled={busy !== null}
            >
              {creating ? <Loader2 className="size-4 animate-spin" /> : null}
              Create key
            </Button>
          </form>
        </CardContent>
      </Card>

      {newToken && (
        <Card className="mb-6 border-primary/50">
          <CardHeader>
            <CardTitle>Copy your token now</CardTitle>
            <CardDescription>
              {newToken.message} This token is shown only once.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col gap-2 sm:flex-row">
              <code className="min-w-0 flex-1 overflow-x-auto rounded-md border border-border/60 bg-muted px-3 py-2 text-xs">
                {newToken.token}
              </code>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  className="cursor-pointer"
                  onClick={() => void copyToken(newToken.token)}
                >
                  <Copy className="size-4" />
                  Copy
                </Button>
                <Button
                  variant="ghost"
                  className="cursor-pointer"
                  onClick={() => setNewToken(null)}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Your keys</CardTitle>
          <CardDescription>
            Refresh a key to replace its token. Revoke a key to turn it off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {keys === undefined ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading keys...
            </div>
          ) : keys.page.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              You have no API keys yet.
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {keys.page.map((key) => {
                const canUse = key.effectiveStatus === "active";
                const rowBusy = busy !== null && busy.kind !== "create" && busy.keyId === key.keyId;
                const refreshing = rowBusy && busy?.kind === "refresh";
                const revoking = rowBusy && busy?.kind === "revoke";
                return (
                  <li
                    key={key.keyId}
                    className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium">
                          {key.name ?? "Untitled key"}
                        </p>
                        <Badge variant={canUse ? "default" : "secondary"}>
                          {statusLabel(key.effectiveStatus)}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {key.tokenPrefix}…{key.tokenLast4} · Created{" "}
                        {formatDate(key.createdAt)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="cursor-pointer"
                        disabled={!canUse || busy !== null}
                        onClick={() =>
                          void handleRefresh(key.keyId, key.name ?? "Untitled key")
                        }
                      >
                        {refreshing ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="size-3.5" />
                        )}
                        Refresh
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="cursor-pointer text-destructive"
                        disabled={!canUse || busy !== null}
                        onClick={() =>
                          void handleRevoke(key.keyId, key.name ?? "Untitled key")
                        }
                      >
                        {revoking ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="size-3.5" />
                        )}
                        Revoke
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
