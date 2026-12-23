// The shader part of the converter: milkdrop-shader-converter 0.0.8's main.cpp (Copyright (c) Jordan Berg, MIT) as a
// program instead of a Node addon. Shaders come in on stdin, "<length>\n<bytes>" each, and the answers go out on stdout,
// "<1 ok | 0 error> <length>\n<bytes>" each. build.mjs builds it.
#include <string>
#include <stdexcept>
#include <cstdio>
#include <cstring>
#include <cctype>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#include "hlsl2glslfork/include/hlsl2glsl.h"
#include "glsl-optimizer/src/glsl/glsl_optimizer.h"
#undef isascii
#define isascii(c) (((unsigned char)(c)) < 128)

static std::string GetCompiledShaderText (ShHandle parser)
{
    std::string txt = Hlsl2Glsl_GetShader (parser);

    int count = Hlsl2Glsl_GetUniformCount (parser);
    if (count > 0)
    {
        const ShUniformInfo* uni = Hlsl2Glsl_GetUniformInfo(parser);
        txt += "\n// uniforms:\n";
        for (int i = 0; i < count; ++i)
        {
            char buf[1000];
            snprintf(buf,1000,"// %s:%s type %d arrsize %d\n", uni[i].name, uni[i].semantic?uni[i].semantic:"<none>", uni[i].type, uni[i].arraySize);
            txt += buf;
        }
    }

    return txt;
}

static std::string ConvertString (std::string shaderStr,
                                  const char* entryPoint,
                                  ETargetVersion version,
                                  unsigned options)
{
    const char* sourceStr = shaderStr.c_str();

    ShHandle parser = Hlsl2Glsl_ConstructCompiler (EShLangFragment);

    std::string text = "";

    int parseOk = Hlsl2Glsl_Parse (parser, sourceStr, version, NULL, options);
    const char* infoLog = Hlsl2Glsl_GetInfoLog( parser );


    if (parseOk)
    {
        static EAttribSemantic kAttribSemantic[] = {
            EAttrSemTangent,
        };
        static const char* kAttribString[] = {
            "TANGENT",
        };
        Hlsl2Glsl_SetUserAttributeNames (parser, kAttribSemantic, kAttribString, 1);

        int translateOk = Hlsl2Glsl_Translate (parser, entryPoint, version, options);
        const char* infoLog = Hlsl2Glsl_GetInfoLog( parser );
        if (translateOk)
        {
            text = GetCompiledShaderText(parser);

            for (size_t i = 0, n = text.size(); i != n; ++i)
            {
                char c = text[i];

                if (!isascii(c))
                {
                    throw std::runtime_error(std::string("Contains non-ascii character: ") + c);
                }
            }

            std::string newSrc;
            newSrc.reserve(text.size());

            newSrc += "#version 300 es\n";
            newSrc += "#define lowp\n";
            newSrc += "#define mediump\n";
            newSrc += "#define highp\n";
            newSrc += "#define gl_Vertex _glesVertex\n";
            newSrc += "#define gl_Normal _glesNormal\n";
            newSrc += "#define gl_Color _glesColor\n";
            newSrc += "#define gl_MultiTexCoord0 _glesMultiTexCoord0\n";
            newSrc += "#define gl_MultiTexCoord1 _glesMultiTexCoord1\n";
            newSrc += "#define gl_MultiTexCoord2 _glesMultiTexCoord2\n";
            newSrc += "#define gl_MultiTexCoord3 _glesMultiTexCoord3\n";
            newSrc += "in highp vec4 _glesVertex;\n";
            newSrc += "in highp vec3 _glesNormal;\n";
            newSrc += "in lowp vec4 _glesColor;\n";
            newSrc += "in highp vec4 _glesMultiTexCoord0;\n";
            newSrc += "in highp vec4 _glesMultiTexCoord1;\n";
            newSrc += "in highp vec4 _glesMultiTexCoord2;\n";
            newSrc += "in highp vec4 _glesMultiTexCoord3;\n";
            newSrc += "#define gl_FragData _glesFragData\n";
            newSrc += "out lowp vec4 _glesFragData[4];\n";
            newSrc += text;

            text = newSrc;
        }
        else
        {
            throw std::runtime_error(std::string("HLSL translation error:") + infoLog);
        }
    }
    else
    {
        throw std::runtime_error(std::string("HLSL parse error:") + infoLog);
    }

    Hlsl2Glsl_DestructCompiler (parser);

    return text;
}


static std::string convert(const std::string &in) {
    Hlsl2Glsl_Initialize();
    std::string text = ConvertString(in, "main", ETargetGLSL_ES_300, ETranslateOpNone), out;
    glslopt_ctx *ctx = glslopt_initialize(kGlslTargetOpenGLES30);
    glslopt_shader *sh = glslopt_optimize(ctx, kGlslOptShaderFragment, text.c_str(), 0);
    bool ok = glslopt_get_status(sh);
    out = ok ? glslopt_get_output(sh) : glslopt_get_log(sh);
    glslopt_shader_delete(sh); glslopt_cleanup(ctx); Hlsl2Glsl_Shutdown();
    if (!ok) throw std::runtime_error("optimize: " + out);
    return out;
}

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
#endif
    int n;
    while (scanf("%d", &n) == 1 && getchar() == '\n') {
        std::string in(n, 0), out; int ok = 1;
        if (n && fread(&in[0], 1, n, stdin) != (size_t)n) return 2;
        try { out = convert(in); } catch (const std::exception &e) { ok = 0; out = e.what(); }
        printf("%d %d\n", ok, (int)out.size()); fwrite(out.data(), 1, out.size(), stdout); fflush(stdout);
    }
    return 0;
}
