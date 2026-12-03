import api from "./axios";

const projectSwmsService = {
  getByProject: async (projectId) => {
    const response = await api.get(`/project-swms/${projectId}`);
    return response.data;
  },

  save: async (projectId, payload) => {
    const response = await api.put(`/project-swms/${projectId}`, payload);
    return response.data;
  },

  sign: async (projectId) => {
    const response = await api.post(`/project-swms/${projectId}/sign`);
    return response.data;
  },

  finalise: async (projectId) => {
    const response = await api.post(`/project-swms/${projectId}/finalise`);
    return response.data;
  },
};

export default projectSwmsService;
