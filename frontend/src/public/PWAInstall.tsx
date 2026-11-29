import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface InstallState {
  available: boolean;
  installed: boolean;
  promptInstall: () => Promise<boolean>;
}

const InstallContext = createContext<InstallState>({
  available: false,
  installed: false,
  promptInstall: async () => false,
});

export function PWAInstallProvider({ children }: { children: ReactNode }) {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const promptInitiated = useRef(false);

  useEffect(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    const syncInstalled = () => setInstalled(media.matches);
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
    };
    const onInstalled = () => {
      setPrompt(null);
      setInstalled(true);
      if (!promptInitiated.current) toast.success("CdMento installed ✓", { action: { label: "Open Workspace", onClick: () => window.location.assign("/workspace") } });
      promptInitiated.current = false;
    };
    syncInstalled();
    media.addEventListener("change", syncInstalled);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      media.removeEventListener("change", syncInstalled);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const value = useMemo<InstallState>(() => ({
    available: prompt !== null,
    installed,
    promptInstall: async () => {
      if (!prompt) return false;
      promptInitiated.current = true;
      try {
        await prompt.prompt();
        const choice = await prompt.userChoice;
        setPrompt(null);
        if (choice.outcome === "accepted") setInstalled(true);
        if (choice.outcome === "dismissed") promptInitiated.current = false;
        return choice.outcome === "accepted";
      } catch {
        promptInitiated.current = false;
        setPrompt(null);
        return false;
      }
    },
  }), [installed, prompt]);

  return <InstallContext.Provider value={value}>{children}</InstallContext.Provider>;
}

export const usePWAInstall = () => useContext(InstallContext);
