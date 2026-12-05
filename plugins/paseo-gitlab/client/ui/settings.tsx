import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ACCOUNTS_KEY, refreshAccountCaches, useRpc } from "../account";
import { useToast } from "@getpaseo/plugin/client/react-native";
import {
  ExternalLink,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  accountsRpc,
  authConnectRpc,
  authDisconnectRpc,
  authStatusRpc,
  useGlabRpc,
  type AccountList,
  type AuthStatus,
} from "../../shared/contract";
import { cronError } from "../../shared/cron";
import { featureSettings, type FeatureValues } from "../../shared/features";
import { applyExplorerSetting, notifyAccountsChanged } from "../plugin-client";
import { STATUS_KEY } from "./queries";
import { useStyles, type Styles } from "./styles";

const DEFAULT_HOST = "https://gitlab.com";

type EventSource = "myEvents" | "allEvents";

const EVENT_SOURCES: ReadonlyArray<{ key: EventSource; label: string; hint: string }> = [
  {
    key: "myEvents",
    label: "My events",
    hint: "My merge requests and issues, mentions of me, my to-dos and my pipelines",
  },
  {
    key: "allEvents",
    label: "Everyone else's events",
    hint: "All other project activity, without the events above",
  },
];

function CronEditor({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled: boolean;
  onSave: (cron: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const error = cronError(draft);
  return (
    <>
      <SettingsInput
        label="Schedule"
        hint="Cron in the daemon machine's local time, e.g. */2 8-20 * * 1-5"
        error={error ?? undefined}
        initialValue={value}
        disabled={disabled}
        onChangeText={setDraft}
      />
      <SettingsAction
        label="Apply schedule"
        actionLabel="Save"
        disabled={disabled || error !== null || draft.trim() === value}
        onPress={() => onSave(draft.trim())}
      />
    </>
  );
}

function FeatureSettings({ styles }: { styles: Styles }) {
  const settings = useSettings(featureSettings);
  if (settings.status !== "ready") return null;
  const values = settings.values;
  const update = async (next: FeatureValues) => {
    if (await settings.save(next, settings.revision)) applyExplorerSetting(next.explorer);
  };
  return (
    <SettingsSection title="Features">
      <SettingsCard>
        <SettingsSwitch
          label="Explorer and review"
          hint="GitLab panel, merge request diff, repository, issue board, header button and attachments"
          value={values.explorer}
          disabled={settings.saving}
          onValueChange={(explorer) => update({ ...values, explorer })}
        />
      </SettingsCard>
      {EVENT_SOURCES.map(({ key, label, hint }) => (
        <SettingsCard key={key}>
          <SettingsSwitch
            label={label}
            hint={hint}
            value={values[key].enabled}
            disabled={settings.saving}
            onValueChange={(enabled) => update({ ...values, [key]: { ...values[key], enabled } })}
          />
          {values[key].enabled ? (
            <CronEditor
              key={values[key].cron}
              value={values[key].cron}
              disabled={settings.saving}
              onSave={(cron) => update({ ...values, [key]: { ...values[key], cron } })}
            />
          ) : null}
        </SettingsCard>
      ))}
      {settings.saveError ? <Text style={styles.error}>{settings.saveError}</Text> : null}
    </SettingsSection>
  );
}
function tokenPageUrl(host: string): string {
  return `${host.replace(/\/+$/, "")}/-/user_settings/personal_access_tokens?name=Paseo&scopes=api`;
}

function daysUntil(iso: string): number {
  return Math.ceil((new Date(`${iso}T23:59:59Z`).getTime() - Date.now()) / 86_400_000);
}

function Connected({
  status,
  onDisconnect,
  busy,
  styles,
}: {
  styles: Styles;
  status: Extract<AuthStatus, { connected: true }>;
  onDisconnect: () => void;
  busy: boolean;
}) {
  const token = status.token;
  const expiresIn = token?.expiresAt ? daysUntil(token.expiresAt) : null;
  const expiry =
    token?.expiresAt == null
      ? "Never"
      : `${token.expiresAt} (${expiresIn != null && expiresIn >= 0 ? `in ${expiresIn} days` : "expired"})`;
  return (
    <SettingsCard>
      <SettingsRow label="Account" hint={status.user.name}>
        <Text style={styles.text}>@{status.user.username}</Text>
      </SettingsRow>
      <SettingsRow label="GitLab">
        <Text style={styles.text}>{status.host}</Text>
      </SettingsRow>
      {token ? (
        <SettingsRow
          label="Token"
          hint={`${token.name} · ${token.scopes.join(", ")}`}
          error={
            expiresIn != null && expiresIn <= 14
              ? "Expires soon: create a new token and connect again."
              : null
          }
        >
          <Text style={styles.text}>{expiry}</Text>
        </SettingsRow>
      ) : (
        <SettingsRow label="Signed in with" hint="Requests use glab's login for this GitLab.">
          <Text style={styles.text}>glab CLI</Text>
        </SettingsRow>
      )}
      <SettingsAction
        label="Disconnect"
        hint={token ? "Removes the saved token." : "Forgets this GitLab. glab stays signed in."}
        actionLabel="Disconnect"
        onPress={onDisconnect}
        disabled={busy}
      />
    </SettingsCard>
  );
}

function ConnectForm({
  status,
  onConnect,
  busy,
  error,
}: {
  status: Extract<AuthStatus, { connected: false }> | undefined;
  onConnect: (input: { host: string; token: string }) => void;
  busy: boolean;
  error: string | null;
}) {
  const [host, setHost] = useState(status?.host ?? DEFAULT_HOST);
  const [token, setToken] = useState("");
  return (
    <SettingsCard>
      <SettingsInput
        label="GitLab address"
        hint="Your GitLab's https address."
        initialValue={host}
        placeholder={DEFAULT_HOST}
        onChangeText={setHost}
        disabled={busy}
      />
      <SettingsInput
        label="Personal access token"
        hint="Scope: api. Stored in the macOS Keychain or, on other systems, a private file. Never shown again."
        placeholder="glpat-…"
        secureTextEntry
        onChangeText={setToken}
        disabled={busy}
        error={error ?? status?.error ?? null}
      />
      <SettingsRow label="Need a token?">
        <ExternalLink href={tokenPageUrl(host || DEFAULT_HOST)}>Create one in GitLab</ExternalLink>
      </SettingsRow>
      <SettingsAction
        label="Connect"
        hint="Checks the token with GitLab before saving it."
        actionLabel={busy ? "Connecting…" : "Connect"}
        onPress={() => onConnect({ host, token })}
        disabled={busy || !token.trim() || !host.trim()}
      />
    </SettingsCard>
  );
}

function GlabOption({
  glab,
  styles,
  onChanged,
}: {
  glab: AccountList["glab"];
  styles: Styles;
  onChanged: () => void;
}) {
  const setUseGlab = useRpc(useGlabRpc);
  const toggle = useMutation({ mutationFn: setUseGlab, onSuccess: onChanged });
  const found = glab.hosts.map((host) => new URL(host).host).join(", ");
  return (
    <SettingsCard>
      <SettingsSwitch
        label="Use glab CLI logins"
        hint="Every GitLab the glab CLI is signed in to works without adding it here. Accounts added here keep their token."
        value={glab.enabled}
        disabled={toggle.isPending}
        onValueChange={(enabled) => toggle.mutate({ enabled })}
      />
      {glab.enabled ? (
        <SettingsRow
          label="Signed in through glab"
          hint={found ? undefined : "Sign in with: glab auth login --hostname <host>"}
          error={glab.error ?? (toggle.error instanceof Error ? toggle.error.message : null)}
        >
          <Text style={styles.text}>{found || "None"}</Text>
        </SettingsRow>
      ) : null}
    </SettingsCard>
  );
}

function AccountCard({ host, styles, onChanged }: { host: string; styles: Styles; onChanged: () => void }) {
  const readStatus = useRpc(authStatusRpc);
  const disconnectRpc = useRpc(authDisconnectRpc);
  const status = useQuery({ queryKey: [...STATUS_KEY, host], queryFn: () => readStatus({ account: host }) });
  const disconnect = useMutation({
    mutationFn: () => disconnectRpc({ account: host }),
    onSuccess: onChanged,
  });
  if (status.isPending) {
    return <Text style={styles.muted}>Checking {new URL(host).host}…</Text>;
  }
  const problem = status.isError
    ? errorText(status.error)
    : status.data.connected
      ? null
      : (status.data.error ?? "The token is missing.");
  if (problem !== null || !status.data?.connected) {
    return (
      <SettingsCard>
        <SettingsRow label="GitLab" error={problem}>
          <Text style={styles.text}>{host}</Text>
        </SettingsRow>
        <SettingsAction
          label="Disconnect"
          hint="Removes this GitLab and its token."
          actionLabel="Disconnect"
          onPress={() => disconnect.mutate()}
          disabled={disconnect.isPending}
        />
      </SettingsCard>
    );
  }
  return (
    <Connected
      status={status.data}
      onDisconnect={() => disconnect.mutate()}
      busy={disconnect.isPending}
      styles={styles}
    />
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Could not reach GitLab.";
}

export function GitLabSettings({ theme }: PluginSurfaceProps) {
  const styles = useStyles(theme);
  const toast = useToast();
  const queryClient = useQueryClient();
  const readAccounts = useRpc(accountsRpc);
  const connectRpc = useRpc(authConnectRpc);
  const accounts = useQuery({ queryKey: [...ACCOUNTS_KEY, ""], queryFn: () => readAccounts({}) });
  const [adding, setAdding] = useState(false);

  const onChanged = () => {
    void queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY });
    void queryClient.invalidateQueries({ queryKey: ["gitlab"] });
    refreshAccountCaches();
    notifyAccountsChanged();
  };
  const connect = useMutation({
    mutationFn: connectRpc,
    onSuccess: () => {
      onChanged();
      setAdding(false);
      toast.show("Connected to GitLab", { variant: "success" });
    },
  });
  const saved = accounts.data?.saved ?? [];
  const viaGlab = accounts.data?.glab.hosts ?? [];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.scroll}>
      <FeatureSettings styles={styles} />
      <SettingsSection title="GitLab">
        {accounts.isPending ? (
          <Text style={styles.muted}>Checking the connection…</Text>
        ) : accounts.isError ? (
          <View style={styles.cardBody}>
            <Text style={styles.error}>{errorText(accounts.error)}</Text>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            {saved.map((host) => (
              <AccountCard key={host} host={host} styles={styles} onChanged={onChanged} />
            ))}
            {(saved.length === 0 && viaGlab.length === 0) || adding ? (
              <ConnectForm
                status={undefined}
                onConnect={(input) => connect.mutate(input)}
                busy={connect.isPending}
                error={connect.error instanceof Error ? connect.error.message : null}
              />
            ) : (
              <SettingsCard>
                <SettingsAction
                  label={saved.length === 0 ? "GitLab with a token" : "Another GitLab"}
                  hint="Each workspace uses the GitLab its origin points at; the panel lets you pick another."
                  actionLabel="Add"
                  onPress={() => setAdding(true)}
                />
              </SettingsCard>
            )}
            {accounts.data ? (
              <GlabOption glab={accounts.data.glab} styles={styles} onChanged={onChanged} />
            ) : null}
          </View>
        )}
      </SettingsSection>
    </ScrollView>
  );
}
