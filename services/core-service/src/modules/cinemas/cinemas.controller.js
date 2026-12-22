import {
  cinemaIdParamsSchema,
  clusterIdParamsSchema,
  createCinemaBodySchema,
  createClusterBodySchema,
  listAdminClustersQuerySchema,
  listCinemasQuerySchema,
  updateCinemaBodySchema,
  updateClusterBodySchema,
} from './cinemas.schema.js';
import {
  parseBody,
  parseParams,
  parseQuery,
  resolveActor,
  sendItem,
  sendPage,
} from './tv2-http.js';

export function createCinemasController({ service }) {
  return {
    async listAdminClusters(req, res) {
      const query = parseQuery(listAdminClustersQuerySchema, req.query);
      const pageData = await service.listAdminClusters(query);
      return sendPage(res, req, pageData, { noStore: true });
    },

    async getAdminCluster(req, res) {
      const { clusterId } = parseParams(clusterIdParamsSchema, req.params);
      const cluster = await service.getAdminCluster(clusterId);
      return sendItem(res, req, cluster, { noStore: true });
    },

    async createCluster(req, res) {
      const body = parseBody(createClusterBodySchema, req.body);
      const cluster = await service.createCluster(body);
      return sendItem(res, req, cluster, { status: 201, noStore: true });
    },

    async updateCluster(req, res) {
      const { clusterId } = parseParams(clusterIdParamsSchema, req.params);
      const body = parseBody(updateClusterBodySchema, req.body);
      const cluster = await service.updateCluster(clusterId, body);
      return sendItem(res, req, cluster, { noStore: true });
    },

    async listCinemas(req, res) {
      const query = parseQuery(listCinemasQuerySchema, req.query);
      const actor = resolveActor(req);
      const pageData = await service.listCinemas(query, actor);
      return sendPage(res, req, pageData, { noStore: actor.isAdmin || actor.isManager });
    },

    async createCinema(req, res) {
      const body = parseBody(createCinemaBodySchema, req.body);
      const cinema = await service.createCinema(body);
      return sendItem(res, req, cinema, { status: 201, noStore: true });
    },

    async updateCinema(req, res) {
      const { cinemaId } = parseParams(cinemaIdParamsSchema, req.params);
      const body = parseBody(updateCinemaBodySchema, req.body);
      const cinema = await service.updateCinema(cinemaId, body);
      return sendItem(res, req, cinema, { noStore: true });
    },
  };
}
