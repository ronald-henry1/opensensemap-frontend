// app/lib/api-schemas/idw-query-schema.ts
import { z } from 'zod'
import { type DeviceExposureType } from '~/db/schema'
import { StandardResponse } from '~/lib/responses'

const IdwQuerySchema = z.object({
  phenomenon: z.string({
    error: () => 'phenomenon is required',
  }),

  bbox: z
    .union([
      z.string().transform((rawBboxString) => {
        return rawBboxString.split(',').map((coordinateString) => Number(coordinateString.trim()));
      }),
      z
        .array(z.union([z.string(), z.number()]))
        .transform((coordinateArray) => {
          return coordinateArray.map((element) => Number(element));
        }),
    ])
    .refine((parsedCoordinates) => {
      const hasCorrectLength = parsedCoordinates.length === 4;
      const allElementsAreNumbers = parsedCoordinates.every((numericValue) => !isNaN(numericValue));
      return hasCorrectLength && allElementsAreNumbers;
    }, {
      message: 'bbox must contain exactly 4 numeric coordinates',
    }),

  exposure: z
    .union([
      z
        .string()
        .transform((rawExposureString) => {
          return rawExposureString.split(',').map((exposureType) => exposureType.trim() as DeviceExposureType);
        }),
      z
        .array(z.string())
        .transform((rawExposureArray) => {
          return rawExposureArray.map((element) => String(element).trim() as DeviceExposureType);
        }),
    ])
    .optional(),

  gridType: z.enum(['hex', 'square', 'triangle']).default('hex'),

  cellWidth: z.coerce.number().min(0.001).default(1),

  power: z.coerce.number().min(1).max(9).default(3),

  variogramModel: z.enum(['spherical', 'exponential', 'gaussian']).default('spherical'),

  logTransform: z
    .union([
      z.boolean(),
      z.string().transform((rawBooleanString) => {
        return rawBooleanString === 'true';
      }),
    ])
    .default(false),

  numberTimeSteps: z.coerce.number().int().min(1).max(10).default(1),

  numClasses: z.coerce.number().int().min(1).default(6),

  hourFrom: z.coerce.number().int().min(0).max(23).default(0),
  hourTo: z.coerce.number().int().min(1).max(24).default(24),

  fromDate: z
    .string()
    .transform((dateString) => new Date(dateString))
    .refine((parsedDate) => !isNaN(parsedDate.getTime()), { message: 'fromDate is invalid' })
    .optional()
    .prefault(() => new Date(Date.now() - 15 * 60 * 1000).toISOString()),

  toDate: z
    .string()
    .transform((dateString) => new Date(dateString))
    .refine((parsedDate) => !isNaN(parsedDate.getTime()), { message: 'toDate is invalid' })
    .optional()
    .prefault(() => new Date().toISOString()),
})

export type IdwQueryParams = z.infer<typeof IdwQuerySchema>


export async function parseIdwQuery(request: Request): Promise<IdwQueryParams> {
  try {
    const requestUrl = new URL(request.url);
    const rawQueryParameters = Object.fromEntries(requestUrl.searchParams);

    const zodParsingResult = IdwQuerySchema.safeParse(rawQueryParameters);

    if (!zodParsingResult.success) {
      const firstParsingIssue = zodParsingResult.error.issues[0];
      const validationErrorMessage = firstParsingIssue.message || 'Invalid query parameters';
      throw StandardResponse.badRequest(validationErrorMessage);
    }

    const validatedQueryData = zodParsingResult.data;

    const currentDateTime = new Date();
    if (validatedQueryData.toDate > currentDateTime) {
      throw StandardResponse.badRequest(
        'Invalid time frame specified: toDate is in the future',
      );
    }

    if (validatedQueryData.fromDate >= validatedQueryData.toDate) {
      throw StandardResponse.badRequest('fromDate must be before toDate');
    }

    if (validatedQueryData.hourFrom >= validatedQueryData.hourTo) {
      throw StandardResponse.badRequest('hourFrom must be before hourTo');
    }

    return validatedQueryData;
  } catch (error) {
    console.error("Fehler beim Parsen der IDW-Query-Parameter:", error);
    throw error;
  }
}