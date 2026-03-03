import { createIntervalManager, type IntervalListener } from "@bekoden/interval-manager";

const intervalManager = createIntervalManager({
  enabled: false,
  intervalSeconds: 90,
});

type IntervalCallback = () => void | Promise<void>;

export function addIntervalCallback(callback: IntervalCallback) {
  const listener: IntervalListener = () => {
    void callback();
  };

  return intervalManager.subscribe(listener);
}

export function startIntervalService() {
  intervalManager.start();
}

export function stopIntervalService() {
  intervalManager.stop();
}

export function setIntervalServiceEnabled(enabled: boolean) {
  intervalManager.setEnabled(enabled);

  if (enabled && !intervalManager.isRunning()) {
    intervalManager.start();
  }

  if (!enabled && intervalManager.isRunning()) {
    intervalManager.stop();
  }
}

export function setIntervalServiceSeconds(seconds: number) {
  intervalManager.setIntervalSeconds(seconds);
}

export function disposeIntervalService() {
  intervalManager.dispose();
}
