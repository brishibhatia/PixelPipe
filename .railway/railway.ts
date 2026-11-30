import { defineRailway, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const pixelpipeVolume = volume("pixelpipe-volume", {
    region: "iad",
    sizeMB: 500,
    allowOnlineResize: true,
    alerts: { usage: { "80": {}, "95": {}, "100": {} } },
  });

  const pixelpipe = service("pixelpipe", {
    build: {
      buildEnvironment: "V3",
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",
    },
    deploy: {
      requiredMountPath: "/data",
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 5,
    },
    healthcheck: "/api/health",
    healthcheckTimeout: 45,
    replicas: { iad: 1 },
    volumeMounts: { "/data": pixelpipeVolume },
  });

  return project("PixelPipe", {
    variables: { managed: false },
    resources: [pixelpipe, pixelpipeVolume],
  });
});
